export interface Clock {
  now(): Date;
}

export class FixedClock implements Clock {
  constructor(private readonly timestamp: Date) {}

  now(): Date {
    return new Date(this.timestamp.getTime());
  }
}

export function createClock(appNow: Date | null = null): Clock {
  if (appNow !== null) {
    return new FixedClock(appNow);
  }
  return {
    now: () => new Date(),
  };
}
