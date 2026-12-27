import type { FastifyError, FastifyInstance } from "fastify";

/** Logs unexpected errors and answers with `message` instead: their own text can contain a query and its values. */
export function hideErrors(app: FastifyInstance, message: string) {
  app.setErrorHandler((err: FastifyError, request, reply) => {
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    request.log.error({ err }, message);
    return reply.status(500).send({ error: message });
  });
}
