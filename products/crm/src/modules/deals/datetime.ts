export function isoToDateTimeLocal(iso: string, offsetMinutes?: number): string {
  if (!iso) return "";
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return "";
  const offset = offsetMinutes ?? instant.getTimezoneOffset();
  return new Date(instant.getTime() - offset * 60_000).toISOString().slice(0, 16);
}

export function dateTimeLocalToIso(value: string, offsetMinutes?: number): string {
  if (!value) return "";
  if (offsetMinutes === undefined) {
    const instant = new Date(value);
    return Number.isNaN(instant.getTime()) ? value : instant.toISOString();
  }
  const wallTimeAsUtc = new Date(`${value}:00.000Z`);
  if (Number.isNaN(wallTimeAsUtc.getTime())) return value;
  return new Date(wallTimeAsUtc.getTime() + offsetMinutes * 60_000).toISOString();
}
