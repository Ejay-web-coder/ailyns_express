// Ailyn's Express only delivers within Mamburao, Occidental Mindoro, so customers pick a barangay
// and may add a street. Orders keep the same columns: `address` is "street, barangay" (or just the
// barangay), and `city` / `province` are always Mamburao / Occidental Mindoro.

export const DELIVERY_CITY = "Mamburao";
export const DELIVERY_PROVINCE = "Occidental Mindoro";

/** Occidental Mindoro's municipalities, for the address form. Only Mamburao is accepted. */
export const MUNICIPALITIES = [
  "Abra de Ilog",
  "Calintaan",
  "Looc",
  "Lubang",
  "Magsaysay",
  "Mamburao",
  "Paluan",
  "Rizal",
  "Sablayan",
  "San Jose",
  "Santa Cruz",
] as const;

export const OUTSIDE_MUNICIPALITY = "Sorry, we only deliver within Mamburao for now. Choose Mamburao to continue.";

/** The message to show when the chosen municipality isn't Mamburao, else "". */
export const municipalityError = (municipality: string | null | undefined) =>
  (municipality ?? DELIVERY_CITY).trim().toLowerCase() === DELIVERY_CITY.toLowerCase() ? "" : OUTSIDE_MUNICIPALITY;

/** Mamburao's 15 barangays (PSA). */
export const BARANGAYS = [
  "Balansay",
  "Fatima (Tii)",
  "Payompon",
  "Poblacion 1",
  "Poblacion 2",
  "Poblacion 3",
  "Poblacion 4",
  "Poblacion 5",
  "Poblacion 6",
  "Poblacion 7",
  "Poblacion 8",
  "San Luis (Ligang)",
  "Talabaan",
  "Tangkalan",
  "Tayamaan",
] as const;

export type DeliveryAddress = { address: string; city: string; province: string };

/** The address to save or order with, from the optional street and the chosen barangay. */
export const mamburaoAddress = (street: string, barangay: string): DeliveryAddress => ({
  address: [street.trim(), barangay.trim()].filter(Boolean).join(", "),
  city: DELIVERY_CITY,
  province: DELIVERY_PROVINCE,
});

/** Splits a saved address line back into street and barangay. `barangay` is "" when it doesn't end with one. */
export function splitAddress(address: string | null | undefined): { street: string; barangay: string } {
  const text = (address ?? "").trim();
  const lower = text.toLowerCase();
  for (const b of BARANGAYS) {
    const name = b.toLowerCase();
    if (lower === name) return { street: "", barangay: b };
    if (lower.endsWith(`, ${name}`)) return { street: text.slice(0, -(name.length + 2)).trim(), barangay: b };
  }
  return { street: text, barangay: "" };
}

/** The barangay in an address line, or "". */
export const barangayOf = (address: string | null | undefined) => splitAddress(address).barangay;
