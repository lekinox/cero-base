declare function within(promise: any, ms: any, what: any): Promise<any>;
declare function overdue(promise: any, ms: any, what: any, onTimeout: any): Promise<any>;
declare function until(emitters: any, check: any, signal: any): Promise<void>;
export { within, overdue, until };
