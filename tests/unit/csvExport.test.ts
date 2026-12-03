import test from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, toCsv } from '../../lib/reports/csv';

test('CT-CSV-01 cells starting with =, +, @, tab or carriage return are prefixed with an apostrophe', () => {
  assert.equal(csvCell('=SUM(A1:A9)'), `"'=SUM(A1:A9)"`);
  assert.equal(csvCell('+91 98450 12345'), `"'+91 98450 12345"`);
  assert.equal(csvCell('@cmd'), `"'@cmd"`);
  assert.equal(csvCell('\t=1+1'), `"'\t=1+1"`);
  assert.equal(csvCell('\r=1+1'), `"'\r=1+1"`);
  // Plain text is untouched apart from quoting.
  assert.equal(csvCell('Masala Dosa'), '"Masala Dosa"');
  assert.equal(csvCell('a=b'), '"a=b"');
});

test('CT-CSV-02 negative numbers are left alone; leading-minus formulas are prefixed', () => {
  assert.equal(csvCell('-5'), '"-5"');
  assert.equal(csvCell('-120.50'), '"-120.50"');
  assert.equal(csvCell('-SUM(A1)'), `"'-SUM(A1)"`);
  assert.equal(csvCell('-'), `"'-"`);
  assert.equal(csvCell('-5+cmd'), `"'-5+cmd"`);
});

test('CT-CSV-03 cells with a quote, comma or line break are quoted with quotes doubled', () => {
  assert.equal(csvCell('Say "hi"'), '"Say ""hi"""');
  assert.equal(csvCell('Dosa, plain'), '"Dosa, plain"');
  assert.equal(csvCell('line 1\nline 2'), '"line 1\nline 2"');
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);

  assert.equal(
    toCsv([
      ['Item', 'Note'],
      ['Chai', 'He said "extra hot", please'],
    ]),
    '﻿"Item","Note"\n"Chai","He said ""extra hot"", please"'
  );
});

test('CT-CSV-04 file starts with the UTF-8 byte-order mark', () => {
  const csv = toCsv([['Metric', 'Value'], ['Gross Sales', '1000.00']]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.equal(csv.slice(1), '"Metric","Value"\n"Gross Sales","1000.00"');
  assert.deepEqual([...Buffer.from(csv, 'utf8').subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(toCsv([]), '﻿');
});
