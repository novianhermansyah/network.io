/**
 * The glossary rule, enforced on the shipped EN + ID content (Review Focus 1):
 * technical terms NEVER translate. Every code span in an Indonesian file must
 * be byte-identical to its English twin (the spans are the glossary lock), and
 * no Indonesian file may render a locked term as a localized word. These tests
 * use the pure glossary helpers from `src/paths/glossary.ts` against the real
 * `content/` files, so a corrupted translation fails loudly at test time.
 */
import { describe, expect, it } from "vitest";
import { parseLab } from "../../src/lab/schema";
import type { LabDoc } from "../../src/lab/schema";
import { parsePath } from "../../src/paths/schema";
import type { PathDoc } from "../../src/paths/schema";
import { extractCodeSpans, findForbidden } from "../../src/paths/glossary";
import type { TKey } from "../../src/i18n/index";
import { en, dictionaries } from "../../src/i18n/index";
import enPathJson from "../../content/en/paths/ccna-wire-route-secure.json";
import idPathJson from "../../content/id/paths/ccna-wire-route-secure.json";
import enVlanBasicsJson from "../../content/en/labs/vlan-basics.json";
import enVlanTrunkingJson from "../../content/en/labs/vlan-trunking.json";
import enHostAddressingJson from "../../content/en/labs/host-addressing.json";
import enStaticRoutingJson from "../../content/en/labs/static-routing.json";
import enInterVlanJson from "../../content/en/labs/success-criterion-inter-vlan.json";
import idVlanBasicsJson from "../../content/id/labs/vlan-basics.json";
import idVlanTrunkingJson from "../../content/id/labs/vlan-trunking.json";
import idHostAddressingJson from "../../content/id/labs/host-addressing.json";
import idStaticRoutingJson from "../../content/id/labs/static-routing.json";
import idInterVlanJson from "../../content/id/labs/success-criterion-inter-vlan.json";

/** Forbidden localized renderings of locked technical terms (the denylist). */
const DENYLIST = ["saklar", "perute", "bingkai", "siaran"];

/** Every human-readable string in a parsed path: bodies + optional lab bodies. */
function pathStrings(doc: PathDoc): string[] {
  const out: string[] = [];
  for (const course of doc.courses) {
    for (const lesson of course.lessons) {
      if (lesson.type === "text") out.push(lesson.body);
      else if (lesson.body !== undefined) out.push(lesson.body);
    }
  }
  return out;
}

/** Every human-readable string in a parsed lab: objective texts + hints. */
function labStrings(doc: LabDoc): string[] {
  const out: string[] = [];
  for (const o of doc.objectives) out.push(o.text);
  for (const h of doc.hints ?? []) out.push(h.text);
  return out;
}

describe("glossary parity across locales", () => {
  it("code_spans_identical_across_locales", () => {
    // The path: each EN lesson's span sequence must equal its ID twin's.
    const enPath = parsePath(enPathJson as unknown);
    const idPath = parsePath(idPathJson as unknown);
    expect(pathStrings(enPath).length).toBeGreaterThan(0);
    expect(extractCodeSpans(pathStrings(enPath).join("\n"))).toEqual(
      extractCodeSpans(pathStrings(idPath).join("\n")),
    );

    // The five labs, per id: objective texts + hints, EN vs ID.
    const labPairs: [unknown, unknown][] = [
      [enVlanBasicsJson, idVlanBasicsJson],
      [enVlanTrunkingJson, idVlanTrunkingJson],
      [enHostAddressingJson, idHostAddressingJson],
      [enStaticRoutingJson, idStaticRoutingJson],
      [enInterVlanJson, idInterVlanJson],
    ];
    for (const [enJson, idJson] of labPairs) {
      const enLab = parseLab(enJson);
      const idLab = parseLab(idJson);
      expect(extractCodeSpans(labStrings(enLab).join("\n"))).toEqual(
        extractCodeSpans(labStrings(idLab).join("\n")),
      );
    }
  });

  it("id_content_has_no_forbidden_renderings", () => {
    // No denylist word (whole-word, case-insensitive) anywhere in ID content.
    const idPath = parsePath(idPathJson as unknown);
    const idLabs = [
      parseLab(idVlanBasicsJson),
      parseLab(idVlanTrunkingJson),
      parseLab(idHostAddressingJson),
      parseLab(idStaticRoutingJson),
      parseLab(idInterVlanJson),
    ];
    for (const body of pathStrings(idPath)) {
      expect(findForbidden(body, DENYLIST)).toEqual([]);
    }
    for (const lab of idLabs) {
      for (const text of labStrings(lab)) {
        expect(findForbidden(text, DENYLIST)).toEqual([]);
      }
    }
  });

  it("id_dictionary_covers_every_TKey", () => {
    const idDict = dictionaries["id"];
    expect(idDict).toBeDefined();
    for (const key of Object.keys(en) as TKey[]) {
      expect(idDict).toHaveProperty(key);
      expect(idDict[key]).not.toBe("");
    }
  });
});
