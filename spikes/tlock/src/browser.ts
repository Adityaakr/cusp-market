import { measure } from "./measure";

const pre = document.getElementById("log")!;
const log = (s: string) => (pre.textContent += s + "\n");
measure(log)
  .then((r) => {
    const report = { runtime: navigator.userAgent, ...r };
    (window as unknown as { __result: unknown }).__result = report;
    document.getElementById("result")!.textContent = JSON.stringify(report, null, 2);
    document.title = "done";
  })
  .catch((e) => {
    document.getElementById("result")!.textContent = `ERROR ${(e as Error).stack}`;
    document.title = "error";
  });
