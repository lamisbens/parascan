export interface ParsedGS1 {
  barcode?: string;
  expiryDate?: string;
  lotNumber?: string;
}

export function parseGS1Barcode(raw: string): ParsedGS1 {
  const input = raw.trim();
  const result: ParsedGS1 = {};

  const gtinMatch = input.match(/(?:\(01\)|^01)(\d{14})/);
  if (gtinMatch) {
    const gtin = gtinMatch[1];
    result.barcode = gtin.startsWith("0") ? gtin.slice(1) : gtin;
  }

  const expMatch = input.match(/(?:\(17\)|17)(\d{6})/);
  if (expMatch) {
    const yymmdd = expMatch[1];
    const yy = Number(yymmdd.slice(0, 2));
    const mm = yymmdd.slice(2, 4);
    const dd = yymmdd.slice(4, 6);
    const yyyy = yy >= 70 ? 1900 + yy : 2000 + yy;
    result.expiryDate = `${yyyy}-${mm}-${dd}`;
  }

  const lotMatch = input.match(/(?:\(10\)|10)([^\x1d\s]+)/);
  if (lotMatch) {
    result.lotNumber = lotMatch[1].trim();
  }

  return result;
}