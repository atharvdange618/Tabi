export function getMarkerOffsets(markers: { lat: number; lng: number }[]): [number, number][] {
  const groups = new Map<string, number[]>();
  const offsets = markers.map<[number, number]>(({ lat, lng }, index) => {
    const key = `${lat},${lng}`;
    const group = groups.get(key);
    if (group) group.push(index);
    else groups.set(key, [index]);
    return [0, 0];
  });

  for (const group of groups.values()) {
    const columns = Math.ceil(Math.sqrt(group.length));
    const rows = Math.ceil(group.length / columns);
    group.forEach((markerIndex, position) => {
      const row = Math.floor(position / columns);
      const rowSize = Math.min(columns, group.length - row * columns);
      offsets[markerIndex] = [
        ((position % columns) - (rowSize - 1) / 2) * 30,
        (row - (rows - 1) / 2) * 42,
      ];
    });
  }
  return offsets;
}
