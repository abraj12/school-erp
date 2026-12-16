const format = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });

/** Amounts travel as whole paise; this is the only place they become rupees for display. */
export const rupees = (paise: number) => format.format(paise / 100);

/** Reads a rupee amount typed by a person. Returns paise, or NaN if it is not an amount. */
export function toPaise(input: FormDataEntryValue | null): number {
  const text = String(input ?? '').trim();
  return /^\d+(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : Number.NaN;
}

export const todayInIndia = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
