/**
 * How a wallet built into this app asks before it signs. An extension wallet has its own window for that; these ask
 * with a dialog on the page (components/app/wallet/WalletApproval.tsx), which registers itself here. The signing runs
 * inside the click on Approve: that is the user gesture Safari wants before it shows a passkey prompt.
 */
export type ApprovalSpec = {
  title: string;
  /** What will be signed, one line each. */
  lines: string[];
  address: string;
  /** The button's words. */
  approve: string;
};
export type Approval = ApprovalSpec & { id: number; run: () => Promise<string | null>; cancel: () => void };

type Listener = (current: Approval | null) => void;
let listener: Listener | null = null;
let queue: Approval[] = [];
let nextId = 1;

const show = () => listener?.(queue[0] ?? null);

/** The dialog, while it is on the page. Returns how to unregister. */
export function onApproval(l: Listener): () => void {
  listener = l;
  show();
  return () => {
    if (listener === l) listener = null;
    for (const a of [...queue]) a.cancel();
  };
}

/** Asks, and resolves with what `work` returned once approved. A failed attempt stays open so it can be tried again. */
export function askApproval<T>(spec: ApprovalSpec, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (!listener) return reject(new Error("This page cannot ask for your approval. Reload it and try again."));
    const id = nextId++;
    let open = true;
    const close = () => {
      open = false;
      queue = queue.filter((a) => a.id !== id);
      show();
    };
    queue.push({
      ...spec,
      id,
      run: async () => {
        try {
          const value = await work();
          // Closed while the passkey prompt was up: the answer is no, whatever was signed is dropped.
          if (open) {
            close();
            resolve(value);
          }
          return null;
        } catch (e) {
          return e instanceof Error && e.message ? e.message : "That did not work. Try again.";
        }
      },
      cancel: () => {
        if (!open) return;
        close();
        reject(new Error("You cancelled the request."));
      },
    });
    show();
  });
}
