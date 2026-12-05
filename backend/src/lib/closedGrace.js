// Pure rule: a saved tender leaves the dashboard one day after it closes.
export const CLOSED_GRACE_MS = 24 * 3600e3;
export const isPastGrace = (closingDate, now = Date.now()) => !!closingDate && new Date(closingDate).getTime() < now - CLOSED_GRACE_MS;
