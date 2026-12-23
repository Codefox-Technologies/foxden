/** No imports, so a client component can read it too. */
export const FENNEC_LEAD_FIELDS = [
  "name",
  "email",
  "company",
  "phone",
  "website",
  "language",
  "message",
  "firstName",
  "lastName",
  "jobTitle",
  "linkedinUrl",
  "hqPhone",
  "vertical",
  "companySize",
  "location",
] as const;

export type FennecLeadField = (typeof FENNEC_LEAD_FIELDS)[number];

/** Each lead field, and the field keys or labels (lowercased, letters and digits only) that name it on a form. */
const NAMED: ReadonlyArray<[FennecLeadField, readonly string[]]> = [
  ["email", ["email", "emailaddress", "workemail", "youremail"]],
  ["firstName", ["firstname", "givenname", "forename"]],
  ["lastName", ["lastname", "surname", "familyname"]],
  ["name", ["name", "fullname", "yourname", "contactname"]],
  ["company", ["company", "companyname", "organisation", "organization", "business", "employer"]],
  ["jobTitle", ["jobtitle", "title", "role", "position"]],
  ["phone", ["phone", "phonenumber", "mobile", "telephone", "tel", "cell"]],
  ["website", ["website", "companywebsite", "url", "site"]],
  ["linkedinUrl", ["linkedin", "linkedinurl", "linkedinprofile"]],
  ["location", ["location", "country", "city", "region"]],
  ["companySize", ["companysize", "employees", "teamsize"]],
  ["message", ["message", "comments", "comment", "notes", "details", "enquiry", "inquiry", "question", "howcanwehelp"]],
];

/** What a field's type alone says it is, where its name says nothing. */
const BY_TYPE: Partial<Record<string, FennecLeadField>> = { email: "email", phone: "phone", long_text: "message" };

export function defaultFennecMapping(fields: ReadonlyArray<{ key: string; label: string; type?: string }>): Record<string, string> {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const out: Record<string, string> = {};
  const used = new Set<string>();
  const take = (lead: FennecLeadField, key: string) => {
    out[lead] = key;
    used.add(key);
  };
  for (const [lead, names] of NAMED) {
    const hit = fields.find((f) => !used.has(f.key) && (names.includes(norm(f.key)) || names.includes(norm(f.label))));
    if (hit) take(lead, hit.key);
  }
  for (const f of fields) {
    const lead = f.type ? BY_TYPE[f.type] : undefined;
    if (lead && !out[lead] && !used.has(f.key)) take(lead, f.key);
  }
  return out;
}
