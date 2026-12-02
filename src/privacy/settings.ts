/**
 * DPDP · Whether this instance is one Flaxvin Technologies runs for a
 * household, and the settings that only matter when it is.
 *
 * On a hosted instance Flaxvin is the Data Fiduciary under the Digital
 * Personal Data Protection Act, 2023, and the Rules made under it (G.S.R.
 * 846(E), notified 13-11-2025) put duties on it: a standalone notice and a
 * consent that can be withdrawn as easily as it was given (Rule 3), security
 * logs kept for a year (Rules 6(1)(e) and 8(3)), a breach reported to the Data
 * Protection Board within 72 hours (Rule 7), and a published contact who can
 * answer questions (Rule 9). Rules 3 and 5 to 16 come into force eighteen
 * months after notification, on 13-05-2027 (Rule 1(4)). Source: the Rules as
 * published, https://dpdpa.com/DPDP_Rules_2025_English_only.pdf, read
 * 02-12-2026; cross-checked against
 * https://www.taxmann.com/post/blog/analysis-indias-dpdp-act-and-rules/.
 *
 * A self-hosted household is its own fiduciary, and none of this changes
 * anything for it unless its operator sets HOSTED=true. A hosted plan
 * (PLAN=solo, household or power) turns it on by itself; HOSTED=false turns it
 * off again. The public demo holds invented data on a disk that resets, has no
 * members of its own, and refuses it.
 */

/** Rule 6(1)(e): logs kept "for a period of one year". The floor, not a default to go under. */
export const MIN_SECURITY_LOG_DAYS = 365;
const MAX_SECURITY_LOG_DAYS = 3650;

/**
 * How long an erasure request waits before it runs, so it can be cancelled.
 *
 * Rule 8(2) asks for 48 hours' notice before erasing data a person has left
 * unused, and only of the large platforms in its Third Schedule; it says
 * nothing about a request the person made themselves. 48 hours is used here as
 * the same idea applied to a request: long enough to catch a mistake, or a
 * request made from somebody else's hands on a borrowed session, and short.
 */
export const ERASURE_NOTICE_HOURS = 48;

export interface HostedPrivacy {
  /** Rule 9 · Who answers questions about the processing, and how to reach them. */
  grievance: { name: string; email: string };
  /** Security log retention in days; at least MIN_SECURITY_LOG_DAYS. */
  securityLogDays: number;
}

export const DEFAULT_GRIEVANCE = {
  name: "Grievance Officer, Flaxvin Technologies",
  email: "privacy@pathayam.app",
};

export class InvalidPrivacySetting extends Error {}

const TRUE_WORDS = ["1", "true", "yes", "on"];
const FALSE_WORDS = ["0", "false", "no", "off"];

/**
 * Read HOSTED, GRIEVANCE_NAME, GRIEVANCE_EMAIL and SECURITY_LOG_DAYS. Null
 * when the instance is not hosted. A value it does not understand stops the
 * process, as PLAN and FEATURE_* do: a typo that quietly switched consent off
 * would be found by nobody.
 */
export function hostedPrivacy(
  env: NodeJS.ProcessEnv, opts: { plan: string; demoMode: boolean },
): HostedPrivacy | null {
  const raw = (env.HOSTED ?? "").trim().toLowerCase();
  let hosted: boolean;
  if (raw === "") hosted = opts.plan !== "selfhost" && !opts.demoMode;
  else if (TRUE_WORDS.includes(raw)) hosted = true;
  else if (FALSE_WORDS.includes(raw)) hosted = false;
  else throw new InvalidPrivacySetting(`HOSTED is '${env.HOSTED}'; use true or false.`);

  if (hosted && opts.demoMode) {
    throw new InvalidPrivacySetting(
      "HOSTED and DEMO_MODE cannot both be on: the demo holds invented data and has no members to ask for consent.",
    );
  }
  if (!hosted) return null;

  const email = (env.GRIEVANCE_EMAIL ?? "").trim() || DEFAULT_GRIEVANCE.email;
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) {
    throw new InvalidPrivacySetting(`GRIEVANCE_EMAIL is '${env.GRIEVANCE_EMAIL}'; use an email address.`);
  }
  const name = (env.GRIEVANCE_NAME ?? "").trim().slice(0, 120) || DEFAULT_GRIEVANCE.name;

  const daysRaw = (env.SECURITY_LOG_DAYS ?? "").trim();
  let securityLogDays = MIN_SECURITY_LOG_DAYS;
  if (daysRaw !== "") {
    const n = Number(daysRaw);
    if (!Number.isInteger(n) || n < MIN_SECURITY_LOG_DAYS || n > MAX_SECURITY_LOG_DAYS) {
      throw new InvalidPrivacySetting(
        `SECURITY_LOG_DAYS is '${env.SECURITY_LOG_DAYS}'; use a whole number of days from ` +
        `${MIN_SECURITY_LOG_DAYS} (the one year the DPDP Rules ask for) to ${MAX_SECURITY_LOG_DAYS}.`,
      );
    }
    securityLogDays = n;
  }
  return { grievance: { name, email }, securityLogDays };
}
