import { OPEN_HOURS_PATTERN } from "@twiggy/shared";

const IST_TIME_ZONE = "Asia/Kolkata";
const IST_TIME_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: IST_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export interface OpenHoursRange {
  startMinutes: number;
  endMinutes: number;
}

export function getIstMinutesOfDay(date: Date): number {
  const parts = IST_TIME_FORMATTER.formatToParts(date);
  const hourPart = parts.find((part) => part.type === "hour")?.value;
  const minutePart = parts.find((part) => part.type === "minute")?.value;
  if (hourPart === undefined || minutePart === undefined) {
    throw new Error("Could not determine Asia/Kolkata time");
  }
  const hours = Number(hourPart);
  const minutes = Number(minutePart);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) {
    throw new Error("Could not determine Asia/Kolkata time");
  }
  return hours * 60 + minutes;
}

export function formatIstHHMM(date: Date): string {
  const minutes = getIstMinutesOfDay(date);
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

export function parseOpenHours(openHours: string): OpenHoursRange | null {
  const match = OPEN_HOURS_PATTERN.exec(openHours.trim());
  if (!match) {
    return null;
  }
  const startHour = Number(match[1]);
  const startMinute = Number(match[2]);
  const endHour = Number(match[3]);
  const endMinute = Number(match[4]);
  const startMinutes = startHour * 60 + startMinute;
  const endMinutes = endHour * 60 + endMinute;
  if (startMinutes === endMinutes) {
    return null;
  }
  return { startMinutes, endMinutes };
}

export function isWithinOpenHours(openHours: string, now: Date): boolean {
  const range = parseOpenHours(openHours);
  if (!range) {
    return false;
  }
  const currentMinutes = getIstMinutesOfDay(now);
  if (range.startMinutes <= range.endMinutes) {
    return (
      currentMinutes >= range.startMinutes && currentMinutes < range.endMinutes
    );
  }
  return currentMinutes >= range.startMinutes || currentMinutes < range.endMinutes;
}

export function isRestaurantOpen(
  restaurant: { isOpen: boolean; openHours: string },
  now: Date,
): boolean {
  if (!restaurant.isOpen) {
    return false;
  }
  return isWithinOpenHours(restaurant.openHours, now);
}
