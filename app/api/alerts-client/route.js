import { onRequest } from "../../../functions/api/alerts-client.js";

export const runtime = "nodejs";

const handle = (request) => onRequest({ request, env: process.env });

export const POST = handle;
export const OPTIONS = handle;
