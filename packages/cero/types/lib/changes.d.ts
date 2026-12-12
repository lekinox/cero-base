declare function withChanges(stream: any): (item: any) => void;
declare function changedPart(held: any, rows: any): {
    start: number;
    drop: number;
    rows: any;
};
declare function touched(database: any, name: any, fn: any): () => any;
export { withChanges, changedPart, touched };
