// Reads the MTN MoMo confirmation SMS the user pastes (or, later, that the phone reads by itself).
// The SMS wording is not fixed by us, so this looks for the three facts we need instead of matching one exact sentence:
//   1. the amount in RWF   2. the phone number that was paid   3. the transaction id
// If MTN's wording differs from what these patterns expect, adjust them here (one file, covered by tests).
import { AppError } from "./errors.js";

// "0788 123 456", "+250788123456", "250788123456" -> "788123456" (the last 9 digits identify a Rwandan number)
export function phoneKey(input: string): string | null {
  const d = input.replace(/\D/g, "");
  const m = /^(?:250)?0?(7[2389]\d{7})$/.exec(d);
  return m ? m[1] : null;
}

export type ParsedSms = { amounts: number[]; phones: string[]; txnId: string | null };

export function parseMomoSms(text: string): ParsedSms {
  const amounts: number[] = [];
  // "30,000 RWF", "30 000RWF", "RWF 30000", "30000.00 RWF"
  const amountRe = /(?:RWF\s*(\d[\d,\s]*(?:\.\d+)?)|(\d[\d,\s]*(?:\.\d+)?)\s*RWF)/gi;
  for (const m of text.matchAll(amountRe)) {
    const n = Number((m[1] ?? m[2]).replace(/[,\s]/g, ""));
    if (Number.isInteger(n)) amounts.push(n);
  }
  const phones = [...text.matchAll(/(?:\+?250|0)?7[2389]\d{7}/g)]
    .map((m) => phoneKey(m[0]))
    .filter((p): p is string => p !== null);
  // "Financial Transaction Id: 123456789", "TxId: 123456789", "Transaction ID 123456789", "Ref: 123456789"
  const txn = /(?:financial\s+transaction\s+id|transaction\s+id|trans(?:action)?\s*id|txn\s*id|tx\s*id|ref(?:erence)?)\s*[:.\-#]?\s*(\d{6,})/i.exec(text);
  return { amounts, phones, txnId: txn ? txn[1] : null };
}

// Throws a clear error unless the SMS matches this payment. Returns the transaction id.
export function checkMomoSms(
  text: string,
  expected: { amount: number; phone: string },
  opts: { checkRecipient: boolean },
): string {
  const p = parseMomoSms(text);
  if (!p.amounts.includes(expected.amount)) {
    throw new AppError(422, "The amount in that message is not the amount you have to pay", "PAYMENT_AMOUNT_MISMATCH");
  }
  const want = phoneKey(expected.phone);
  if (opts.checkRecipient && (!want || !p.phones.includes(want))) {
    throw new AppError(422, "That message is not for a payment to the number you entered", "PAYMENT_RECIPIENT_MISMATCH");
  }
  if (!p.txnId) {
    throw new AppError(422, "Could not find the transaction id in that message", "PAYMENT_TXN_MISSING");
  }
  return p.txnId;
}
