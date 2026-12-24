// Letter templates the offline agent fills in from a document's facts, in
// the document's language. Claude can write its own body instead; either
// way the result is saved as a draft the user edits before sending.

import type { DocumentDetail, LetterKind, User } from "../../shared/types.ts";

export interface LetterDraft {
  kind: LetterKind;
  title: string;
  recipient: string;
  body: string;
}

const fmtDate = (iso: string, lang: "nl" | "en") =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(lang === "nl" ? "nl-NL" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function draftLetter(kind: LetterKind, doc: DocumentDetail, user: User, opts: { reason?: string; today: string; endDate?: string | null }): LetterDraft {
  const lang = doc.language === "nl" ? "nl" : "en";
  const issuer = doc.issuer ?? (lang === "nl" ? "de klantenservice" : "Customer Service");
  const ref = doc.fields.reference;
  const date = fmtDate(opts.today, lang);
  const name = user.name || user.email;
  const end = opts.endDate ? fmtDate(opts.endDate, lang) : null;

  if (lang === "nl") {
    const intro = `${issuer}\nT.a.v. de klantenservice\n\n${date}\n\n`;
    if (kind === "cancellation") {
      return {
        kind,
        title: `Opzegging ${issuer}`,
        recipient: issuer,
        body:
          `${intro}Betreft: opzegging ${doc.title}${ref ? ` (nummer ${ref})` : ""}\n\nGeachte heer/mevrouw,\n\n` +
          `Hierbij zeg ik mijn overeenkomst${ref ? ` met nummer ${ref}` : ""} op ${end ? `per ${end}, of zoveel eerder als contractueel mogelijk is` : "per de eerst mogelijke datum"}.` +
          `${opts.reason ? ` De reden is ${opts.reason}.` : ""}\n\n` +
          `Wilt u de opzegging en de einddatum schriftelijk aan mij bevestigen? Ik ga ervan uit dat na de einddatum geen bedragen meer worden geïncasseerd.\n\n` +
          `Met vriendelijke groet,\n\n${name}\n${user.email}`,
      };
    }
    if (kind === "objection") {
      return {
        kind,
        title: `Bezwaar ${issuer}`,
        recipient: issuer,
        body:
          `${intro}Betreft: bezwaar tegen ${doc.title}${ref ? ` (kenmerk ${ref})` : ""}${doc.issuedOn ? ` van ${fmtDate(doc.issuedOn, "nl")}` : ""}\n\nGeachte heer/mevrouw,\n\n` +
          `Hierbij maak ik bezwaar tegen het genoemde besluit.${opts.reason ? ` Ik ben het er niet mee eens omdat ${opts.reason}.` : " [Licht hier toe waarom u het er niet mee eens bent.]"}\n\n` +
          `Ik verzoek u het besluit te herzien. Een kopie van het besluit is bijgevoegd.\n\nMet vriendelijke groet,\n\n${name}\n${user.email}`,
      };
    }
    return {
      kind,
      title: `Verzoek aan ${issuer}`,
      recipient: issuer,
      body: `${intro}Betreft: ${doc.title}${ref ? ` (nummer ${ref})` : ""}\n\nGeachte heer/mevrouw,\n\n${opts.reason ?? "[Uw verzoek]"}\n\nMet vriendelijke groet,\n\n${name}\n${user.email}`,
    };
  }

  const intro = `${issuer}\nCustomer Service\n\n${date}\n\n`;
  if (kind === "cancellation") {
    return {
      kind,
      title: `Cancellation: ${issuer}`,
      recipient: issuer,
      body:
        `${intro}Re: cancellation of ${doc.title}${ref ? ` (reference ${ref})` : ""}\n\nDear Sir or Madam,\n\n` +
        `I am writing to cancel my agreement${ref ? ` with reference ${ref}` : ""} ${end ? `with effect from ${end}, or earlier if the contract allows` : "at the earliest possible date"}.` +
        `${opts.reason ? ` The reason is ${opts.reason}.` : ""}\n\n` +
        `Please confirm the cancellation and the final date in writing, and stop any further payments after that date.\n\nKind regards,\n\n${name}\n${user.email}`,
    };
  }
  if (kind === "objection") {
    return {
      kind,
      title: `Objection: ${issuer}`,
      recipient: issuer,
      body:
        `${intro}Re: objection to ${doc.title}${ref ? ` (reference ${ref})` : ""}\n\nDear Sir or Madam,\n\n` +
        `I wish to object to this decision.${opts.reason ? ` I disagree because ${opts.reason}.` : " [Explain why you disagree.]"}\n\nPlease review it and confirm receipt of this objection.\n\nKind regards,\n\n${name}\n${user.email}`,
    };
  }
  return {
    kind,
    title: `Request to ${issuer}`,
    recipient: issuer,
    body: `${intro}Re: ${doc.title}${ref ? ` (reference ${ref})` : ""}\n\nDear Sir or Madam,\n\n${opts.reason ?? "[Your request]"}\n\nKind regards,\n\n${name}\n${user.email}`,
  };
}
