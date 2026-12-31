/**
 * Puts a full-width table's first and last cells on the workbench's 12px edge,
 * where the strips and heads above it start. The shared table keeps a card's
 * 16px, which stands a step inside them in a pane without a frame.
 */
export const TABLE_EDGE = "[&_:is(td,th):first-child]:pl-3 [&_:is(td,th):last-child]:pr-3"
