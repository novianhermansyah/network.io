/**
 * The shipped sample labs (the starter content): the `netlab/1`
 * documents under `labs/`, each parsed through `parseLab` AT MODULE LOAD
 * so a malformed sample fails loudly at import — shipped content is
 * validated content.
 *
 * The JSON travels through the bundler (never `fs`), so this module
 * stays pure TypeScript and DOM-free like the rest of `src/lab/**`.
 */
import staticRouting from "../../labs/static-routing.json";
import successCriterionInterVlan from "../../labs/success-criterion-inter-vlan.json";
import vlanBasics from "../../labs/vlan-basics.json";
import type { LabDoc } from "./schema";
import { parseLab } from "./schema";

/** The three shipped sample labs, parsed and validated at import time. */
export const SAMPLE_LABS: LabDoc[] = [
  successCriterionInterVlan,
  vlanBasics,
  staticRouting,
].map((json) => parseLab(json));
