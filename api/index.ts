/** Единственная функция Vercel: все адреса приходят сюда (см. rewrites в vercel.json). */
import { handleRequest } from "../src/app.js";

export default { fetch: handleRequest };
