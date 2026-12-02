import { createHash, type Hash } from "node:crypto";
import mongoose, { type ClientSession } from "mongoose";
import { LIMITS } from "../../../shared/constants.ts";
import {
  estimateItinerary,
  type AnyTripProposalPayload,
  type CascadeDeleteCounts,
  type ConfirmedReservationSnapshot,
  type RemovedDayPreview,
  type ReplacedDayPreview,
  type SavedItinerary,
  type TripDeletePreview,
  type TripDeleteProposalPayload,
  type TripProposalPayload,
  type TripProposalReview,
  type TripUpdatePreview,
  type TripUpdateProposalPayload,
  type UpdateEstimateSummary,
} from "../../../shared/validations/mcp.ts";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../lib/errors.ts";
import { dateKey, getDatesInRange } from "../lib/helpers.ts";
import { findActiveMembership } from "../middleware/permissions.ts";
import {
  Activity,
  BudgetSettings,
  Checklist,
  ChecklistItem,
  Comment,
  Day,
  Expense,
  File,
  Notification,
  PendingInvite,
  Poll,
  Reservation,
  Settlement,
  Trip,
  TripMember,
} from "../models/index.ts";
import { TripChangeProposal, type TripChangeProposalDocument } from "../models/TripChangeProposal.ts";
import {
  createTrip,
  deleteTripCascadeInSession,
  destroyTripCloudinaryAssets,
  updateTrip,
} from "./trip.service.ts";

const approvalWindowMs = 30 * 60 * 1000;

function isUpdatePayload(payload: AnyTripProposalPayload): payload is TripUpdateProposalPayload {
  return "action" in payload && payload.action === "update";
}

function isDeletePayload(payload: AnyTripProposalPayload): payload is TripDeleteProposalPayload {
  return "action" in payload && payload.action === "delete";
}

function withSession<T>(query: mongoose.Query<T, unknown>, session?: ClientSession): mongoose.Query<T, unknown> {
  return session ? query.session(session) : query;
}

interface RevisionRow {
  _id: unknown;
  updatedAt?: Date | null;
}

async function addRevisionDigest(
  hash: Hash,
  label: string,
  load: () => Promise<RevisionRow[]>,
): Promise<void> {
  const rows = await load();
  hash.update(`${label}:${rows.length}`);
  for (const row of rows) {
    hash.update(`|${String(row._id)}@${row.updatedAt?.getTime() ?? 0}`);
  }
  hash.update("\n");
}

async function computeUpdatePreview(
  userId: string,
  payload: TripUpdateProposalPayload,
  session?: ClientSession,
): Promise<TripUpdatePreview> {
  const requiredRoles = payload.fields ? ["owner"] : ["owner", "editor"];
  const membershipQuery = findActiveMembership(payload.tripId, userId, requiredRoles);
  const membership = session ? await membershipQuery.session(session) : await membershipQuery;
  if (!membership) {
    throw new ForbiddenError(
      payload.fields
        ? "Only the trip owner can update trip fields."
        : "You do not have permission to edit this trip.",
    );
  }

  const tripQuery = Trip.findById(payload.tripId);
  const trip = session ? await tripQuery.session(session).lean() : await tripQuery.lean();
  if (!trip) {
    throw new NotFoundError("Trip not found");
  }

  const oldStartDate = trip.startDate;
  const oldEndDate = trip.endDate;
  const newStartDate = payload.fields?.startDate ? new Date(payload.fields.startDate) : oldStartDate;
  const newEndDate = payload.fields?.endDate ? new Date(payload.fields.endDate) : oldEndDate;

  if (newEndDate < newStartDate) {
    throw new ValidationError("endDate must be on or after startDate");
  }
  const diffDays = (newEndDate.getTime() - newStartDate.getTime()) / 86_400_000 + 1;
  if (diffDays > LIMITS.TRIP_MAX_DAYS) {
    throw new ValidationError(`Trip duration cannot exceed ${LIMITS.TRIP_MAX_DAYS} days`);
  }

  const oldKeys = new Set(getDatesInRange(oldStartDate, oldEndDate).map(dateKey));
  const newKeys = new Set(getDatesInRange(newStartDate, newEndDate).map(dateKey));
  const removedKeys = [...oldKeys].filter((k) => !newKeys.has(k)).sort();
  const addedDates = [...newKeys].filter((k) => !oldKeys.has(k)).sort();

  const daysQuery = Day.find({ tripId: payload.tripId }).sort({ date: 1 });
  const days = session ? await daysQuery.session(session).lean() : await daysQuery.lean();
  const dayByDate = new Map(days.map((d) => [dateKey(d.date), d]));

  const actsQuery = Activity.find({ tripId: payload.tripId }).sort({ position: 1 });
  const activities = session ? await actsQuery.session(session).lean() : await actsQuery.lean();
  const actsByDayId = new Map<string, typeof activities>();
  for (const act of activities) {
    const key = act.dayId.toString();
    const list = actsByDayId.get(key) ?? [];
    list.push(act);
    actsByDayId.set(key, list);
  }

  const mapActs = (dayId: string) =>
    (actsByDayId.get(dayId) ?? []).map((a) => ({
      activityId: a._id.toString(),
      title: a.title,
      updatedAt: (a.updatedAt instanceof Date ? a.updatedAt : new Date()).toISOString(),
    }));

  const removedDays: RemovedDayPreview[] = removedKeys.map((date) => {
    const day = dayByDate.get(date);
    return {
      date,
      activities: day ? mapActs(day._id.toString()) : [],
    };
  });

  const replacedDays: ReplacedDayPreview[] = [];
  for (const update of payload.itineraryUpdates ?? []) {
    if (!newKeys.has(update.date)) {
      throw new ValidationError(`Date ${update.date} is outside the trip date range.`);
    }
    const day = dayByDate.get(update.date);
    replacedDays.push({
      date: update.date,
      existingActivities: day ? mapActs(day._id.toString()) : [],
      newStops: update.stops,
    });
  }

  const resQuery = Reservation.find({ tripId: payload.tripId, status: "confirmed" }).sort({ _id: 1 });
  const confirmedResDocs = session ? await resQuery.session(session).lean() : await resQuery.lean();
  const confirmedReservations: ConfirmedReservationSnapshot[] = confirmedResDocs.map((r) => ({
    reservationId: r._id.toString(),
    title: r.title,
    type: r.type,
    status: r.status,
    datetime: r.datetime ? r.datetime.toISOString() : null,
    updatedAt: (r.updatedAt instanceof Date ? r.updatedAt : new Date()).toISOString(),
  }));

  const budgetQuery = BudgetSettings.findOne({ tripId: payload.tripId }).select("totalBudget");
  const budgetDoc = session ? await budgetQuery.session(session).lean() : await budgetQuery.lean();
  const totalBudget = budgetDoc?.totalBudget ?? trip.planning?.approvedBudget ?? null;

  const previousKnownPaise = activities.reduce(
    (sum, a) => sum + (a.estimatedCost != null ? Math.round(a.estimatedCost * 100) : 0),
    0,
  );

  const updatesByDate = new Map((payload.itineraryUpdates ?? []).map((u) => [u.date, u.stops]));
  const missing: { title: string; date: string }[] = [];
  const daily = [...newKeys].sort().map((date) => {
    const updatedStops = updatesByDate.get(date);
    if (updatedStops) {
      let knownPaise = 0;
      for (const stop of updatedStops) {
        if (stop.costPaise === null) {
          missing.push({ title: stop.title, date });
        } else {
          knownPaise += stop.costPaise;
        }
      }
      return { date, knownPaise };
    }
    const existingDay = dayByDate.get(date);
    const existingActs = existingDay ? (actsByDayId.get(existingDay._id.toString()) ?? []) : [];
    let knownPaise = 0;
    for (const act of existingActs) {
      if (act.estimatedCost == null) {
        missing.push({ title: act.title, date });
      } else {
        knownPaise += Math.round(act.estimatedCost * 100);
      }
    }
    return { date, knownPaise };
  });

  const knownPaise = daily.reduce((sum, d) => sum + d.knownPaise, 0);
  const estimate: UpdateEstimateSummary = {
    daily,
    previousKnownPaise,
    knownPaise,
    deltaPaise: knownPaise - previousKnownPaise,
    missing,
    shortfallPaise: totalBudget == null ? null : Math.max(0, knownPaise - Math.round(totalBudget * 100)),
  };

  return {
    action: "update",
    tripId: payload.tripId,
    title: trip.title,
    currentStartDate: dateKey(oldStartDate),
    currentEndDate: dateKey(oldEndDate),
    ...(payload.fields ? { fields: payload.fields } : {}),
    addedDates,
    removedDays,
    replacedDays,
    confirmedReservations,
    estimate,
  };
}

async function computeCascadeCounts(tripId: string, session?: ClientSession): Promise<CascadeDeleteCounts> {
  const s = <T,>(q: mongoose.Query<T, unknown>) => withSession(q, session);
  const checklistIds = await s(Checklist.find({ tripId }).distinct("_id"));
  // Sequential on purpose: every read shares the same transaction session, and
  // MongoDB does not support parallel operations on one session.
  const days = await s(Day.countDocuments({ tripId }));
  const activities = await s(Activity.countDocuments({ tripId }));
  const members = await s(TripMember.countDocuments({ tripId }));
  const pendingInvites = await s(PendingInvite.countDocuments({ tripId }));
  const reservations = await s(Reservation.countDocuments({ tripId }));
  const expenses = await s(Expense.countDocuments({ tripId }));
  const settlements = await s(Settlement.countDocuments({ tripId }));
  const checklists = await s(Checklist.countDocuments({ tripId }));
  const checklistItems = checklistIds.length > 0
    ? await s(ChecklistItem.countDocuments({ checklistId: { $in: checklistIds } }))
    : 0;
  const files = await s(File.countDocuments({ tripId }));
  const comments = await s(Comment.countDocuments({ tripId }));
  const polls = await s(Poll.countDocuments({ tripId }));
  const notifications = await s(Notification.countDocuments({ tripId }));
  const budget = await s(BudgetSettings.findOne({ tripId }).select("_id")).lean();

  return {
    days,
    activities,
    members,
    pendingInvites,
    reservations,
    expenses,
    settlements,
    checklists,
    checklistItems,
    files,
    comments,
    polls,
    notifications,
    hasBudgetSettings: Boolean(budget),
  };
}

async function computeDeleteFingerprint(tripId: string, session?: ClientSession): Promise<string> {
  const hash = createHash("sha256");
  const tripQuery = withSession(Trip.findById(tripId).select("_id updatedAt"), session);
  const trip = await tripQuery.lean();
  if (!trip) {
    throw new NotFoundError("Trip not found");
  }
  await addRevisionDigest(hash, "trip", () => Promise.resolve([trip]));

  const checklistIds = await withSession(Checklist.find({ tripId }).distinct("_id"), session);
  const revisions: [string, () => Promise<RevisionRow[]>][] = [
    ["members", () => withSession(TripMember.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["pendingInvites", () => withSession(PendingInvite.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["days", () => withSession(Day.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["activities", () => withSession(Activity.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["comments", () => withSession(Comment.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["checklists", () => withSession(Checklist.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["checklistItems", () =>
      checklistIds.length > 0
        ? withSession(ChecklistItem.find({ checklistId: { $in: checklistIds } }).select("_id updatedAt").sort({ _id: 1 }), session).lean()
        : Promise.resolve([])],
    ["files", () => withSession(File.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["reservations", () => withSession(Reservation.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["budgetSettings", () => withSession(BudgetSettings.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["expenses", () => withSession(Expense.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["settlements", () => withSession(Settlement.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["polls", () => withSession(Poll.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
    ["notifications", () => withSession(Notification.find({ tripId }).select("_id updatedAt").sort({ _id: 1 }), session).lean()],
  ];
  for (const [label, load] of revisions) {
    // Sequential on purpose: every read shares the same transaction session.
    // eslint-disable-next-line no-await-in-loop
    await addRevisionDigest(hash, label, load);
  }
  return hash.digest("hex");
}

async function computeDeletePreview(
  userId: string,
  tripId: string,
  session?: ClientSession,
): Promise<TripDeletePreview> {
  const membershipQuery = findActiveMembership(tripId, userId, ["owner"]);
  const membership = session ? await membershipQuery.session(session) : await membershipQuery;
  if (!membership) {
    throw new ForbiddenError("Only the trip owner can delete a trip.");
  }

  const tripQuery = Trip.findById(tripId).select("title destination startDate endDate");
  const trip = session ? await tripQuery.session(session).lean() : await tripQuery.lean();
  if (!trip) {
    throw new NotFoundError("Trip not found");
  }

  const cascadeCounts = await computeCascadeCounts(tripId, session);
  const fingerprint = await computeDeleteFingerprint(tripId, session);
  return {
    action: "delete",
    tripId,
    title: trip.title,
    destination: trip.destination,
    startDate: dateKey(trip.startDate),
    endDate: dateKey(trip.endDate),
    cascadeCounts,
    fingerprint,
  };
}

export async function prepareTripChange(userId: string, payload: AnyTripProposalPayload) {
  const expiresAt = new Date(Date.now() + approvalWindowMs);
  if (isUpdatePayload(payload)) {
    const previewSnapshot = await computeUpdatePreview(userId, payload);
    const proposal = await TripChangeProposal.create({
      userId,
      action: "update",
      targetTripId: payload.tripId,
      payload,
      previewSnapshot,
      expiresAt,
      purgeAt: expiresAt,
    });
    return { proposalId: proposal._id.toString(), ...toReview(proposal) };
  }

  if (isDeletePayload(payload)) {
    const previewSnapshot = await computeDeletePreview(userId, payload.tripId);
    const proposal = await TripChangeProposal.create({
      userId,
      action: "delete",
      targetTripId: payload.tripId,
      payload,
      previewSnapshot,
      expiresAt,
      purgeAt: expiresAt,
    });
    return { proposalId: proposal._id.toString(), ...toReview(proposal) };
  }

  const proposal = await TripChangeProposal.create({
    userId,
    action: "create",
    payload,
    expiresAt,
    purgeAt: expiresAt,
  });
  return { proposalId: proposal._id.toString(), ...toReview(proposal) };
}

function toReview(proposal: TripChangeProposalDocument): TripProposalReview {
  const appliedTripId = proposal.tripId?.toString() ?? (proposal.appliedAt ? proposal.targetTripId?.toString() : undefined);
  const isApplied = Boolean(proposal.appliedAt ?? proposal.tripId);
  if (!isApplied && proposal.expiresAt.getTime() <= Date.now()) {
    throw new ConflictError("Trip proposal expired. Prepare a new proposal.");
  }

  let status: TripProposalReview["status"] = "pending";
  if (isApplied) {
    status = "applied";
  } else if (proposal.approvedAt) {
    status = "approved";
  }

  if (proposal.action === "update") {
    return {
      action: "update",
      preview: proposal.previewSnapshot as TripUpdatePreview,
      status,
      expiresAt: proposal.expiresAt.toISOString(),
      tripId: appliedTripId,
    };
  }

  if (proposal.action === "delete") {
    return {
      action: "delete",
      preview: proposal.previewSnapshot as TripDeletePreview,
      status,
      expiresAt: proposal.expiresAt.toISOString(),
      tripId: appliedTripId,
    };
  }

  const { title, departureLocation, destination, startDate, endDate, travelerCount, totalBudget, itinerary } =
    proposal.payload as TripProposalPayload;
  return {
    action: "create",
    preview: {
      action: "create",
      title,
      departureLocation,
      destination,
      startDate,
      endDate,
      travelerCount: travelerCount ?? null,
      totalBudget: totalBudget ?? null,
      ...(itinerary && { itinerary, estimate: estimateItinerary(itinerary, totalBudget) }),
      isPublic: false,
    },
    status,
    expiresAt: proposal.expiresAt.toISOString(),
    tripId: appliedTripId,
  };
}

export async function getTripChange(userId: string, proposalId: string) {
  const proposal = await TripChangeProposal.findOne({ _id: proposalId, userId }).lean();
  if (!proposal) {
    throw new NotFoundError("Trip proposal not found");
  }
  return toReview(proposal);
}

export async function approveTripChange(userId: string, proposalId: string, confirmDelete?: boolean) {
  const existing = await TripChangeProposal.findOne({ _id: proposalId, userId }).lean();
  if (!existing) {
    throw new NotFoundError("Trip proposal not found");
  }
  if (existing.action === "delete" && !confirmDelete) {
    throw new ValidationError("Confirm trip deletion explicitly to approve this proposal.");
  }

  const now = new Date();
  await TripChangeProposal.updateOne(
    { _id: proposalId, userId, expiresAt: { $gt: now }, approvedAt: { $exists: false } },
    { $set: { approvedAt: now } },
  );
  return getTripChange(userId, proposalId);
}

export async function applyTripChange(userId: string, proposalId: string) {
  const result = await applyTripChangeInternal(userId, proposalId);
  return result.tripId;
}

export async function applyTripChangeDetailed(userId: string, proposalId: string) {
  return applyTripChangeInternal(userId, proposalId);
}

async function applyTripChangeInternal(
  userId: string,
  proposalId: string,
): Promise<{ action: "create" | "update" | "delete"; tripId: string; deleted?: boolean }> {
  interface CloudinaryCleanup {
    tripId: string;
    files: { cloudinaryId: string; resourceType: string }[];
    coverImageUrl?: string | null;
  }

  const { outcome, cloudinaryCleanup } = await mongoose.connection.transaction<{
    outcome: { action: "create" | "update" | "delete"; tripId: string; deleted?: boolean };
    cloudinaryCleanup?: CloudinaryCleanup;
  }>(async (session) => {
    const proposal = await TripChangeProposal.findOne({ _id: proposalId, userId }).session(session);
    if (!proposal) {
      throw new NotFoundError("Trip proposal not found");
    }

    if (proposal.appliedAt || proposal.tripId) {
      const existingId = (proposal.tripId ?? proposal.targetTripId)?.toString() ?? "";
      return {
        outcome: {
          action: proposal.action,
          tripId: existingId,
          ...(proposal.action === "delete" ? { deleted: true } : {}),
        },
      };
    }

    if (proposal.expiresAt.getTime() <= Date.now()) {
      throw new ConflictError("Trip proposal expired. Prepare a new proposal.");
    }
    if (!proposal.approvedAt) {
      throw new ConflictError("Approve this proposal in Tabi first.");
    }

    if (proposal.action === "update") {
      const payload = proposal.payload as TripUpdateProposalPayload;
      const expected = proposal.previewSnapshot as TripUpdatePreview;
      const current = await computeUpdatePreview(userId, payload, session);

      if (
        current.currentStartDate !== expected.currentStartDate ||
        current.currentEndDate !== expected.currentEndDate ||
        JSON.stringify(current.removedDays) !== JSON.stringify(expected.removedDays) ||
        JSON.stringify(current.replacedDays.map((d) => ({ date: d.date, existingActivities: d.existingActivities }))) !==
          JSON.stringify(expected.replacedDays.map((d) => ({ date: d.date, existingActivities: d.existingActivities }))) ||
        JSON.stringify(current.confirmedReservations ?? []) !== JSON.stringify(expected.confirmedReservations ?? []) ||
        JSON.stringify(current.estimate ?? null) !== JSON.stringify(expected.estimate ?? null)
      ) {
        throw new ConflictError("Trip data, costs or confirmed reservations changed after this proposal was prepared. Prepare a new proposal.");
      }

      if (payload.fields) {
        await updateTrip(payload.tripId, payload.fields, session);
      }

      if (payload.itineraryUpdates && payload.itineraryUpdates.length > 0) {
        const ownerObjId = new mongoose.Types.ObjectId(userId);
        const tripObjId = new mongoose.Types.ObjectId(payload.tripId);
        const days = await Day.find({ tripId: tripObjId }).session(session).lean();
        const dayByDate = new Map(days.map((d) => [dateKey(d.date), d._id]));

        const targetDayIds: mongoose.Types.ObjectId[] = [];
        const revisedResearch: SavedItinerary = [];
        const newActivities: {
          _id: mongoose.Types.ObjectId;
          tripId: mongoose.Types.ObjectId;
          dayId: mongoose.Types.ObjectId;
          createdBy: mongoose.Types.ObjectId;
          title: string;
          type: string;
          startTime?: string;
          endTime?: string;
          location: string;
          notes: string;
          position: number;
          estimatedCost?: number;
        }[] = [];

        for (const update of payload.itineraryUpdates) {
          const dayId = dayByDate.get(update.date);
          if (!dayId) {
            throw new ValidationError(`Date ${update.date} is outside the trip date range.`);
          }
          targetDayIds.push(dayId);
          const stops = update.stops.map((stop, position) => {
            const activityId = new mongoose.Types.ObjectId();
            newActivities.push({
              _id: activityId,
              tripId: tripObjId,
              dayId,
              createdBy: ownerObjId,
              title: stop.title,
              type: stop.type,
              startTime: stop.startTime,
              endTime: stop.endTime,
              location: stop.location,
              notes: stop.notes ?? "",
              position: (position + 1) * 1024,
              estimatedCost: stop.costPaise === null ? undefined : stop.costPaise / 100,
            });
            return { ...stop, activityId: activityId.toString() };
          });
          revisedResearch.push({ date: update.date, stops });
        }

        const existingIds = await Activity.find({ tripId: tripObjId, dayId: { $in: targetDayIds } })
          .distinct("_id")
          .session(session);
        if (existingIds.length > 0) {
          // Sequential on purpose: every write shares the same transaction session.
          await Activity.deleteMany({ _id: { $in: existingIds } }).session(session);
          await Comment.deleteMany({ tripId: tripObjId, targetId: { $in: existingIds } }).session(session);
          await Expense.updateMany({ tripId: tripObjId, activityId: { $in: existingIds } }, { $set: { activityId: null } }).session(session);
        }
        if (newActivities.length > 0) {
          await Activity.insertMany(newActivities, { session });
        }

        const trip = await Trip.findById(tripObjId).select("planning").session(session).lean();
        if (trip?.planning) {
          const researchByDate = new Map((trip.planning.itinerary ?? [])
            .filter(({ date }) => dayByDate.has(date))
            .map((day) => [day.date, day]));
          for (const day of revisedResearch) {
            researchByDate.set(day.date, day);
          }
          const itinerary = [...researchByDate.values()].sort((a, b) => a.date.localeCompare(b.date));
          await Trip.updateOne({ _id: tripObjId }, { $set: { "planning.itinerary": itinerary } }, { session });
        }
      }

      proposal.appliedAt = new Date();
      proposal.tripId = new mongoose.Types.ObjectId(payload.tripId);
      proposal.purgeAt = undefined;
      await proposal.save({ session });
      return { outcome: { action: "update" as const, tripId: payload.tripId } };
    }

    if (proposal.action === "delete") {
      const payload = proposal.payload as TripDeleteProposalPayload;
      const expected = proposal.previewSnapshot as TripDeletePreview;
      const current = await computeDeletePreview(userId, payload.tripId, session);

      if (
        current.title !== expected.title ||
        current.startDate !== expected.startDate ||
        current.endDate !== expected.endDate ||
        current.fingerprint !== expected.fingerprint ||
        JSON.stringify(current.cascadeCounts) !== JSON.stringify(expected.cascadeCounts)
      ) {
        throw new ConflictError("Trip data changed after this proposal was prepared. Prepare a new proposal.");
      }

      const tripDoc = await Trip.findById(payload.tripId).select("coverImageUrl").session(session).lean();
      const files = await File.find({ tripId: payload.tripId }).select("cloudinaryId resourceType").session(session).lean();

      await deleteTripCascadeInSession(payload.tripId, session);
      proposal.appliedAt = new Date();
      proposal.purgeAt = undefined;
      await proposal.save({ session });
      return {
        outcome: { action: "delete" as const, tripId: payload.tripId, deleted: true },
        cloudinaryCleanup: {
          tripId: payload.tripId,
          files,
          coverImageUrl: tripDoc?.coverImageUrl,
        },
      };
    }

    const { title, departureLocation, destination, startDate, endDate, travelerCount, totalBudget, itinerary } =
      proposal.payload as TripProposalPayload;
    const trip = await createTrip(userId, {
      title,
      destination,
      startDate,
      endDate,
      travelerCount: travelerCount ?? undefined,
      initialBudget: totalBudget ?? undefined,
    }, {
      session,
      planning: { departureLocation, travelerCountUndecided: travelerCount == null },
      itinerary,
    });
    proposal.tripId = trip._id;
    proposal.appliedAt = new Date();
    proposal.purgeAt = undefined;
    await proposal.save({ session });
    return { outcome: { action: "create" as const, tripId: trip._id.toString() } };
  });

  if (cloudinaryCleanup) {
    const { tripId, files, coverImageUrl } = cloudinaryCleanup;
    await destroyTripCloudinaryAssets(tripId, files, coverImageUrl);
  }

  return outcome;
}
