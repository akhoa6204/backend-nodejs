function configuredOrigins(env = process.env) {
  return (env.CORS_ORIGIN || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function getCorsOptions(env = process.env) {
  const allowedOrigins = configuredOrigins(env);

  return {
    origin(origin, callback) {
      // Requests without an Origin header are not browser cross-origin requests.
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
  };
}

export function getSocketCorsOptions(env = process.env) {
  return getCorsOptions(env);
}
