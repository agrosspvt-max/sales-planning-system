import { AsyncLocalStorage } from "node:async_hooks";

/**
 * On the testing site only: inside a simulator operation the shared `prisma` leads to the simulator's own connection,
 * everywhere else to the normal one. The app's services need not know. Kept on the server itself, so every bundle
 * that loads this file shares it.
 */
const store = globalThis as unknown as { testingRoute?: AsyncLocalStorage<object> };
const route = (store.testingRoute ??= new AsyncLocalStorage<object>());
export const routed = { run };
function run<T>(client: object, work: () => Promise<T>) { return route.run(client, work); }

export function routedClient<T extends object>(main: T): T {
  return new Proxy(main, {
    get(target, key) {
      const client = (route.getStore() as T | undefined) ?? target;
      const value = Reflect.get(client, key, client);
      return typeof value === "function" ? value.bind(client) : value;
    },
  });
}
