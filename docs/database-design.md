# Database Design

> Last updated: 2026-12-02. MongoDB (Atlas M0 in production, MongoDB 8 locally) via Mongoose 9.2. All ObjectId references use `Schema.Types.ObjectId` with `ref`.

---

## Collection Naming

Mongoose derives collection names from the model name: lowercase and pluralized. None of the models set a `collection` option, so the real names have no underscores:

| Model | Collection |
| --- | --- |
| `User` | `users` |
| `Trip` | `trips` |
| `TripMember` | `tripmembers` |
| `PendingInvite` | `pendinginvites` |
| `Day` | `days` |
| `Activity` | `activities` |
| `Comment` | `comments` |
| `Checklist` | `checklists` |
| `ChecklistItem` | `checklistitems` |
| `File` | `files` |
| `Reservation` | `reservations` |
| `BudgetSettings` | `budgetsettings` |
| `Expense` | `expenses` |
| `Settlement` | `settlements` |
| `Poll` | `polls` |
| `Notification` | `notifications` |
| `TripChangeProposal` | `tripchangeproposals` |

`TripChangeProposal` is not exported from `server/src/models/index.ts`; it is imported from its own file. That is why older docs counted 16 collections. The collection exists and is used by the MCP approval flow.

---

## Entity Relationship Overview

```mermaid
erDiagram
    USERS ||--o{ TRIPS : "creates"
    USERS ||--o{ TRIPMEMBERS : "joins"
    USERS ||--o{ NOTIFICATIONS : "receives"
    USERS ||--o{ TRIPCHANGEPROPOSALS : "requests"
    TRIPS ||--o{ TRIPMEMBERS : "has"
    TRIPS ||--o{ PENDINGINVITES : "has"
    TRIPS ||--o{ DAYS : "contains"
    TRIPS ||--o{ COMMENTS : "has"
    TRIPS ||--o{ CHECKLISTS : "has"
    TRIPS ||--o{ FILES : "stores"
    TRIPS ||--o{ RESERVATIONS : "tracks"
    TRIPS ||--o{ EXPENSES : "logs"
    TRIPS ||--o{ SETTLEMENTS : "records"
    TRIPS ||--o{ POLLS : "asks"
    TRIPS ||--o{ NOTIFICATIONS : "generates"
    TRIPS ||--|| BUDGETSETTINGS : "configures"
    DAYS ||--o{ ACTIVITIES : "schedules"
    CHECKLISTS ||--o{ CHECKLISTITEMS : "contains"
    COMMENTS ||--o{ COMMENTS : "threads"
```

---

## 1. Users

Synced from Clerk via webhook. Read-mostly: the application only writes on `user.created` and `user.updated`, plus one counter on trip creation. Every other collection references users by `_id`, never by `clerkId`.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `clerkId` | String | yes | | Unique. Clerk's external user ID |
| `email` | String | yes | | Unique. Synced from Clerk |
| `name` | String | yes | | Display name |
| `avatarUrl` | String | no | `""` | Clerk-hosted profile image |
| `tripCreationVersion` | Number | no | | `select: false`. Incremented on every trip create; never exposed in API responses |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ clerkId: 1 }` | Unique | Auth middleware resolves Clerk ID to a user |
| `{ email: 1 }` | Unique | Invite resolution by email |

**Design decisions:**

- No auth tokens are stored. Clerk owns the session lifecycle.
- `tripCreationVersion` is hidden by default so it never leaks through API responses.

---

## 2. Trips

The central entity. Almost every other collection hangs off a trip through `tripId`.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `title` | String | yes | | Max 100 |
| `description` | String | no | `""` | Max 500 |
| `destination` | String | no | `""` | Max 200. Also used by Discover search |
| `startDate` | Date | yes | | Midnight UTC |
| `endDate` | Date | yes | | Must be on or after `startDate` |
| `travelerCount` | Number | no | `1` | Min 1. A planning hint, not the member count |
| `planning` | Embedded | no | | Present when a trip came from MCP research |
| `planning.departureLocation` | String | yes (inside `planning`) | | Max 200 |
| `planning.travelerCountUndecided` | Boolean | no | | The agent explicitly left headcount open |
| `planning.itinerary` | Mixed | no | | Researched itinerary, stops and booking checks |
| `planning.approvedBudget` | Number | no | | Group budget approved with the plan |
| `coverImageUrl` | String | no | `""` | Cloudinary URL |
| `createdBy` | ObjectId | yes | | Ref → `users`. Immutable in practice |
| `isPublic` | Boolean | no | `false` | Enables the public trip page and Discover |
| `tags` | String[] | no | `[]` | Max 10 tags, each 1–20 characters |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ createdBy: 1 }` | Normal | Secondary "trips I created" lookup |
| `{ isPublic: 1, createdAt: -1 }` | Compound | Discover, newest first |
| `{ isPublic: 1, destination: 1 }` | Compound | Discover destination filter |
| `{ isPublic: 1, tags: 1 }` | Multikey | Discover tag filter |

**Design decisions:**

- The dashboard query goes through `tripmembers` first, then populates the trip. The `createdBy` index is not the hot path.
- `planning` stores agent research separately from the itinerary documents. The calendar still reads `days` and `activities`; `planning.itinerary` feeds the research panel, booking checks and the cost estimate.
- Days are generated when a trip is created and reconciled whenever the date range changes.

---

## 3. Trip Members

The junction between users and trips, and the most queried collection in the system. Every authenticated request to a trip resource checks membership here first.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `userId` | ObjectId | yes | | Ref → `users` |
| `role` | String | yes | | Enum: `owner`, `editor`, `viewer` |
| `status` | String | yes | `"active"` | Enum: `active`, `pending` |
| `invitedBy` | ObjectId | yes | | Ref → `users`. Self-reference for the owner |
| `joinedAt` | Date | no | | Set when status becomes `active` |
| `pendingOwnershipTransfer` | Embedded | no | | Present while a transfer awaits acceptance |
| `pendingOwnershipTransfer.fromUserId` | ObjectId | yes (inside) | | Ref → `users` |
| `pendingOwnershipTransfer.transferredAt` | Date | yes (inside) | | |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ tripId: 1, userId: 1 }` | Unique | Prevent duplicate memberships; also the permission check |
| `{ userId: 1, status: 1 }` | Compound | Dashboard: all active trips for a user |
| `{ tripId: 1 }` partial, `pendingOwnershipTransfer: { $exists: true }` | Unique | At most one pending ownership transfer per trip |

**Invariants (application code):**

1. Exactly one `owner` per trip.
2. The owner cannot leave or be removed without a transfer.
3. A transfer is a request: the target accepts or declines. Acceptance swaps roles in one transaction.

---

## 4. Pending Invites

Invitations for email addresses that may not belong to a Tabi user. Ephemeral by design.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `email` | String | yes | | Lowercased before storage |
| `role` | String | yes | | Enum: `editor`, `viewer`. Never `owner` |
| `invitedBy` | ObjectId | yes | | Ref → `users` |
| `token` | String | yes | | Unique, 32-byte hex |
| `expiresAt` | Date | yes | | Seven days after creation |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ token: 1 }` | Unique | Accept/decline by URL token |
| `{ tripId: 1, email: 1 }` | Unique | One invite per email per trip |
| `{ expiresAt: 1 }` | TTL, `expireAfterSeconds: 0` | Mongo removes expired invites |

---

## 5. Days

One document per calendar date in the trip range. Auto-generated on trip creation, then reconciled when dates change.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `date` | Date | yes | | Midnight UTC |
| `label` | String | no | `""` | e.g. "Arrival Day" |
| `notes` | String | no | `""` | |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ tripId: 1, date: 1 }` | Unique | Prevent duplicate days; serves "all days for this trip, sorted" |

**Design decisions:**

- Shrinking the date range deletes the removed days, their activities, comments on those targets, and unlinks expenses. It also prunes `planning.itinerary` entries that referenced the removed dates, so research and cost estimates do not outlive the days they describe.
- Expanding the range creates the missing days. Existing days are untouched.

---

## 6. Activities

Items inside a day. Reordering uses a float `position`.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `dayId` | ObjectId | yes | | Ref → `days` |
| `tripId` | ObjectId | yes | | Ref → `trips`. Denormalized for permission checks |
| `title` | String | yes | | Max 200 |
| `type` | String | yes | | Enum: `sightseeing`, `food`, `transport`, `accommodation`, `activity`, `other` |
| `startTime` | String | no | | `"HH:mm"`, time of day only |
| `endTime` | String | no | | `"HH:mm"` |
| `location` | String | no | `""` | |
| `notes` | String | no | `""` | |
| `estimatedCost` | Number | no | | Used in budget projections |
| `position` | Number | yes | | Float for fractional ordering |
| `createdBy` | ObjectId | yes | | Ref → `users` |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ dayId: 1, position: 1 }` | Compound | Activities for a day, ordered |
| `{ tripId: 1 }` | Normal | Permission checks and trip-wide budget aggregation |

**Design decisions:**

- `tripId` is denormalized so authorization does not join through `days` on every activity request.
- Fractional positions avoid renumbering on every drag. `(2.0 + 3.0) / 2 = 2.5` inserts between neighbors.
- Times are strings, not Dates, because the parent day already carries the calendar date.

---

## 7. Comments

Threaded comments on a day or an activity, with one level of replies and emoji reactions.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `targetType` | String | yes | | Enum: `day`, `activity` |
| `targetId` | ObjectId | yes | | Polymorphic reference to Day or Activity |
| `body` | String | yes | | Max 2000 |
| `authorId` | ObjectId | yes | | Ref → `users` |
| `parentId` | ObjectId | no | `null` | Ref → `comments` |
| `isEdited` | Boolean | no | `false` | Set on body edits |
| `reactions` | Array | no | `[]` | Max 6 emoji types |
| `reactions[].emoji` | String | yes | | Max 10 characters |
| `reactions[].users` | ObjectId[] | no | | Ref → `users` |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ tripId: 1, targetType: 1, targetId: 1 }` | Compound | Comments for one day or activity |

**Design decisions:**

- A single polymorphic pair (`targetType`, `targetId`) keeps the query generic. The API rejects replies to replies.
- Reaction users live in an embedded array. Reaction reads always happen with the comment, so a separate collection would add a join for no benefit.

---

## 8. Checklists

Named lists such as "Packing List" or "Pre-departure".

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `title` | String | yes | | Max 100 |
| `position` | Number | yes | | Order among checklists |
| `createdBy` | ObjectId | yes | | Ref → `users` |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ tripId: 1, position: 1 }` | Compound | Checklists for a trip, ordered |

---

## 9. Checklist Items

Checkable items inside a checklist.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `checklistId` | ObjectId | yes | | Ref → `checklists` |
| `label` | String | yes | | Max 200 |
| `isChecked` | Boolean | no | `false` | |
| `checkedBy` | ObjectId | no | `null` | Ref → `users` |
| `checkedAt` | Date | no | `null` | |
| `position` | Number | yes | | Order inside the checklist |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ checklistId: 1, position: 1 }` | Compound | Items for a checklist, ordered |

`checkedBy` and `checkedAt` are written together and cleared together. The trip cascade deletes these through the checklist IDs because they do not carry `tripId`.

---

## 10. Files

Cloudinary metadata. The binary lives in Cloudinary; MongoDB stores the reference.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `filename` | String | yes | | Cloudinary public ID |
| `originalName` | String | yes | | User's filename |
| `mimeType` | String | yes | | Server-validated |
| `sizeBytes` | Number | yes | | |
| `cloudinaryId` | String | yes | | Cloudinary asset ID |
| `cloudinaryUrl` | String | yes | | Secure delivery URL |
| `resourceType` | String | yes | `"image"` | Enum: `image`, `video`, `raw`. Needed when deleting |
| `uploadedBy` | ObjectId | yes | | Ref → `users` |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ tripId: 1 }` | Normal | All files for a trip |

Deleting a file calls `cloudinary.uploader.destroy()` with the stored `resourceType` first, then removes the Mongo document. If Cloudinary reports anything other than `ok` or `not found`, the delete throws and the document stays, so the two do not drift silently. On trip deletion the database cascade commits first, then Cloudinary cleanup runs; a failed cleanup is logged, not rolled back.

---

## 11. Reservations

Manually entered flights, hotels and other bookings. Not synced from providers.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `type` | String | yes | | Enum: `flight`, `hotel`, `car_rental`, `restaurant`, `activity`, `other` |
| `title` | String | yes | | Max 200 |
| `confirmationNumber` | String | no | `""` | Shown in JetBrains Mono |
| `provider` | String | no | `""` | Airline, hotel chain, etc. |
| `datetime` | Date | no | | Flight or check-in time |
| `notes` | String | no | `""` | |
| `fileId` | ObjectId | no | `null` | Ref → `files` |
| `status` | String | no | `"confirmed"` | Enum: `confirmed`, `pending` |
| `createdBy` | ObjectId | yes | | Ref → `users` |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ tripId: 1 }` | Normal | All reservations for a trip |

Confirmed reservations are part of the MCP update staleness check. Changing one after a proposal was prepared forces a fresh review.

---

## 12. Budget Settings

One document per trip. It stores the total budget only; amounts are plain numbers and the UI formats them in INR.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips`. Unique |
| `totalBudget` | Number | yes | | |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ tripId: 1 }` | Unique | One budget per trip |

---

## 13. Expenses

Ledger entries for money spent on the trip.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `description` | String | yes | | Max 200 |
| `amount` | Number | yes | | Min 0 |
| `category` | String | yes | | Enum: `accommodation`, `food`, `transport`, `activities`, `shopping`, `misc` |
| `paidBy` | ObjectId | yes | | Ref → `users` |
| `splitAmong` | Array | no | | User IDs sharing the expense |
| `date` | Date | no | | When the expense occurred |
| `activityId` | ObjectId | no | `null` | Ref → `activities` |
| `fileId` | ObjectId | no | `null` | Ref → `files` |
| `createdBy` | ObjectId | yes | | Ref → `users` |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ tripId: 1, category: 1 }` | Compound | Category breakdown |
| `{ tripId: 1, paidBy: 1 }` | Compound | Per-person totals |

There is no `currency` field. A settlement or expense is a number in the same unit for the whole trip; the client formats INR.

---

## 14. Settlements

Records of a debt being paid back. The balance matrix folds these in with expenses.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `fromUserId` | ObjectId | yes | | Ref → `users`. Who paid |
| `toUserId` | ObjectId | yes | | Ref → `users`. Who received |
| `amount` | Number | yes | | Min 0 |
| `createdBy` | ObjectId | no | | Ref → `users`. Optional for rows created before this field |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ tripId: 1 }` | Normal | All settlements for a trip |
| `{ tripId: 1, fromUserId: 1, toUserId: 1 }` | Compound | Pair lookup while calculating balances |

Settlements are deleted when the trip is deleted. Deleting one restores the balance because the matrix reads both expenses and settlements on each request.

---

## 15. Polls

Group decisions. Options and their votes are embedded in the poll.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `question` | String | yes | | Max 500 |
| `options` | Array | yes | | 2–10 enforced by the API |
| `options[].text` | String | yes | | Max 200 |
| `options[].votes` | ObjectId[] | no | `[]` | Ref → `users` |
| `status` | String | yes | `"open"` | Enum: `open`, `closed` |
| `winningOptionId` | ObjectId | no | | Set when closed |
| `createdBy` | ObjectId | yes | | Ref → `users` |
| `createdAt` | Date | auto | | |
| `updatedAt` | Date | auto | | |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ tripId: 1 }` | Normal | Trip lookup |
| `{ tripId: 1, createdAt: -1 }` | Compound | Newest polls first |

Votes are `ObjectId` references, not strings. Embedding keeps a full poll read to one document. Closing a poll sets `status` and `winningOptionId`; the API defaults the winner to the leading option but accepts an override.

---

## 16. Notifications

In-app notifications with a 90-day TTL.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `userId` | ObjectId | yes | | Ref → `users`. Recipient |
| `tripId` | ObjectId | yes | | Ref → `trips` |
| `type` | String | yes | | See the list below |
| `actorId` | ObjectId | yes | | Ref → `users`. Who triggered it |
| `message` | String | yes | | Max 500 |
| `metadata` | Mixed | no | `{}` | Event-specific payload |
| `isRead` | Boolean | no | `false` | |
| `createdAt` | Date | no | `Date.now` | TTL: 90 days (`expires: 7776000`) |

There is no `updatedAt`. The schema sets `timestamps: false`.

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ userId: 1 }` | Normal | Declared on the field |
| `{ tripId: 1 }` | Normal | Declared on the field |
| `{ isRead: 1 }` | Normal | Declared on the field |
| `{ createdAt: 1 }` | TTL | Auto-delete after 90 days |
| `{ userId: 1, isRead: 1, createdAt: -1 }` | Compound | Inbox, unread first |
| `{ tripId: 1, createdAt: -1 }` | Compound | Trip activity |
| `{ userId: 1, tripId: 1, createdAt: -1 }` | Compound | One user's notifications for one trip |

**Types:**

`ownership_transfer_requested`, `ownership_transfer_declined`, `ownership_transferred`, `member_left`, `member_invited`, `comment_created`, `expense_added`, `role_changed`, `activity_updated`, `reservation_added`, `trip_updated`, `poll_created`.

Events are emitted by services and consumed by `notification.service.ts` through a typed EventEmitter. The client polls the inbox every 10 seconds.

---

## 17. Trip Change Proposals

Short-lived drafts created by MCP clients. The traveler approves a proposal on a signed-in Tabi page; the agent then applies it. This collection is what keeps an agent from writing to a trip on its own authority.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `_id` | ObjectId | auto | | |
| `userId` | ObjectId | yes | | Ref → `users`. The traveler who requested it |
| `action` | String | yes | `"create"` | Enum: `create`, `update`, `delete` |
| `targetTripId` | ObjectId | no | | Ref → `trips`. Required for update and delete |
| `payload` | Mixed | yes | | Immutable. The exact intended change |
| `previewSnapshot` | Mixed | no | | Immutable. Preview plus impact summary |
| `expiresAt` | Date | yes | | Approval deadline |
| `purgeAt` | Date | no | | TTL. Unset once applied so the receipt survives |
| `approvedAt` | Date | no | | Set on the Tabi approval page |
| `appliedAt` | Date | no | | Set after a successful write |
| `tripId` | ObjectId | no | | Ref → `trips`. The created or updated trip |

**Indexes:**

| Index | Type | Rationale |
| --- | --- | --- |
| `{ purgeAt: 1 }` | TTL, `expireAfterSeconds: 0` | Deletes unapplied drafts at expiry |

**Design decisions:**

- `payload` and `previewSnapshot` are immutable. The approval page shows exactly what the agent prepared.
- Applying re-reads the trip, its budget estimate and its confirmed reservations. If any changed after approval, the proposal is rejected and a fresh one is required.
- Applying is idempotent. `appliedAt` and `tripId` let a retried tool call return the same result instead of writing twice.
- The trip cascade does not delete proposals. They are receipts, and they expire through `purgeAt` when the change was never applied.

---

## Cross-Cutting Concerns

### Soft Deletes vs Hard Deletes

All deletes are hard deletes. Soft deletes would add `deletedAt: null` filters to every query and a second cascade path, which this scope does not justify.

### Timestamps

Most schemas use `timestamps: true`. `notifications` opts out and manages `createdAt` itself for the TTL. `tripchangeproposals` has no timestamps; its lifecycle fields (`expiresAt`, `approvedAt`, `appliedAt`) say more than `updatedAt` would.

### Cascading Deletions

Deleting a trip runs `deleteTripCascadeInSession` inside a transaction. Order does not matter for referential integrity, but every write shares one session and runs sequentially because the driver does not support parallel operations on a single session.

```
tripmembers        WHERE tripId = ?
pendinginvites     WHERE tripId = ?
days               WHERE tripId = ?
activities         WHERE tripId = ?
comments           WHERE tripId = ?
checklists         WHERE tripId = ?
files              WHERE tripId = ?
reservations       WHERE tripId = ?
budgetsettings     WHERE tripId = ?
expenses           WHERE tripId = ?
settlements        WHERE tripId = ?
polls              WHERE tripId = ?
notifications      WHERE tripId = ?
checklistitems     WHERE checklistId IN (checklists for the trip)
trips              WHERE _id = ?
```

Two follow-ups run after the transaction commits: Cloudinary deletion for file assets and the cover image, and nothing for proposals. Proposal receipts stay until their own TTL.

### When a Trip's Dates Shrink

`updateTrip` removes days outside the new range, deletes their activities, deletes comments on those days and activities, and nulls `expense.activityId` for removed activities. It also pulls matching entries from `planning.itinerary` so research does not point at deleted days. The whole set of writes shares one transaction session and runs sequentially.

### Query Access Patterns Summary

| Query | Collection | Index |
| --- | --- | --- |
| User by Clerk ID | `users` | `{ clerkId: 1 }` |
| Dashboard: my trips | `tripmembers` | `{ userId: 1, status: 1 }` |
| Permission check | `tripmembers` | `{ tripId: 1, userId: 1 }` |
| Pending transfer guard | `tripmembers` | partial unique `{ tripId: 1 }` |
| Days for a trip | `days` | `{ tripId: 1, date: 1 }` |
| Activities for a day | `activities` | `{ dayId: 1, position: 1 }` |
| Comments on a target | `comments` | `{ tripId: 1, targetType: 1, targetId: 1 }` |
| Budget by category | `expenses` | `{ tripId: 1, category: 1 }` |
| Per-person spend | `expenses` | `{ tripId: 1, paidBy: 1 }` |
| Balances with settlements | `settlements` | `{ tripId: 1 }` |
| Accept invite | `pendinginvites` | `{ token: 1 }` |
| User by email | `users` | `{ email: 1 }` |
| Inbox, unread first | `notifications` | `{ userId: 1, isRead: 1, createdAt: -1 }` |
| Unread count | `notifications` | `{ userId: 1, isRead: 1, createdAt: -1 }` |
| Trip notifications | `notifications` | `{ tripId: 1, createdAt: -1 }` |
| Discover newest | `trips` | `{ isPublic: 1, createdAt: -1 }` |
| Discover by destination | `trips` | `{ isPublic: 1, destination: 1 }` |
| Discover by tag | `trips` | `{ isPublic: 1, tags: 1 }` |
| Proposal lookup | `tripchangeproposals` | `_id` plus TTL on `{ purgeAt: 1 }` |

### Collection Count

**17 collections:** `users`, `trips`, `tripmembers`, `pendinginvites`, `days`, `activities`, `comments`, `checklists`, `checklistitems`, `files`, `reservations`, `budgetsettings`, `expenses`, `settlements`, `polls`, `notifications`, `tripchangeproposals`.
