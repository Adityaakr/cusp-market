import type { ProviderId } from "../gpus";
import type { CloudProvider } from "../provider";
import { akash } from "./akash";
import { aws } from "./aws";
import { gcp } from "./gcp";
import { ionet } from "./ionet";
import { lambda } from "./lambda";
import { modal } from "./modal";
import { runpod } from "./runpod";
import { vast } from "./vast";

export const CLOUDS: Record<ProviderId, CloudProvider> = { runpod, vast, lambda, modal, aws, gcp, akash, ionet };
