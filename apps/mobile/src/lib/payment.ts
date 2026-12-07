// src/lib/payment.ts
// How the MoMo dial code is built. One place, used by the payment pop-up for every payment
// (savings and expenses), so nothing else in the app hardcodes a dial string.
//
//   *182*1*1*  +  phone number  +  *  +  amount  +  #       e.g.  *182*1*1*0788123456*30000#

// The fixed start of the code
export const DIAL_PREFIX = "*182*1*1*";

// Optional: a number that is filled in automatically in the pop-up (leave "" to start empty).
// Later this can come from the backend instead.
export const DEFAULT_PAY_TO = "";

// The number last used in this session: the next payment starts with it already typed
let lastPhone = DEFAULT_PAY_TO;
export const getLastPhone = (): string => lastPhone;
export const rememberPhone = (phone: string): void => {
  lastPhone = phone;
};

// "0788 123 456", "+250788123456" and "788123456" all become "0788123456". Returns null if it is not a valid number.
export function normalizePhone(input: string): string | null {
  let d = input.replace(/\D/g, "");
  if (d.startsWith("250") && d.length === 12) d = "0" + d.slice(3);
  else if (d.length === 9 && d.startsWith("7")) d = "0" + d;
  return /^07\d{8}$/.test(d) ? d : null;
}

// What the pop-up hands back when the user taps "I've paid": the number they paid and the MTN confirmation message.
// The server checks the message (amount, number, transaction id) before it believes the payment.
export type PaymentEvidence = { phone: string; smsText: string };

// The code to dial. `phone` should already be normalized.
export function buildDialString(phone: string, amount: number): string {
  return `${DIAL_PREFIX}${phone}*${Math.round(amount)}#`;
}
