/**
 * Quote one CSV cell. Cells that a spreadsheet would read as a formula are
 * prefixed with an apostrophe; plain negative numbers are left alone.
 */
export const csvCell = (value: string) => {
  const escaped = /^[=+@\t\r]|^-(?![0-9]+(?:[.][0-9]+)?$)/.test(value) ? `'${value}` : value;
  return `"${escaped.replace(/"/g, '""')}"`;
};

/** Build a UTF-8 CSV document (with byte-order mark) from rows of cells. */
export const toCsv = (rows: string[][]) => '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\n');
