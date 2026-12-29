/** `npm run preview:stub`: the built site on this machine, with made-up people. */
import { start } from "./stack.mjs";

const { base } = await start(Number(process.env.PORT ?? 4321));
console.log(
  `${base}\nSign in: open ${base}/auth/login, copy \`state\` from the address, then open ${base}/callback?code=good&state=<state>`,
);
