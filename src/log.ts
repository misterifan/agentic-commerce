import pino from "pino";

export const log = pino(
  process.env.NODE_ENV === "production"
    ? {}
    : { transport: { target: "pino-pretty", options: { colorize: true, ignore: "pid,hostname" } } },
);
