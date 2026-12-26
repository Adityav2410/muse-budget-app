import { QueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { ActionDef } from "./index";

export const spaceQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyActions = Record<string, ActionDef<any, any>>;
type Client<A extends AnyActions> = {
  [K in keyof A]: (args: z.input<A[K]["request"]>) => Promise<z.output<A[K]["response"]>>;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ApiResponse<C, K extends keyof C> = C[K] extends (...a: any[]) => Promise<infer R> ? R : never;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ApiRequest<C, K extends keyof C> = C[K] extends (a: infer A) => any ? A : never;

export function createActionClient<A extends AnyActions>(): Client<A> {
  return new Proxy({}, {
    get: (_t, action: string) => async (args: unknown) => {
      const res = await fetch("./actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, args }),
      });
      const body = (await res.json()) as { ok: boolean; result?: unknown; error?: string };
      if (!body.ok) throw new Error(body.error ?? "That did not go through.");
      return body.result;
    },
  }) as Client<A>;
}
