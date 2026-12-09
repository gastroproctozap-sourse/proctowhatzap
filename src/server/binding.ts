type ServerBindingEnv = {
  HOSTNAME?: string;
  PORT?: string;
};

export function getServerBinding(
  env: ServerBindingEnv = {
    HOSTNAME: process.env.HOSTNAME,
    PORT: process.env.PORT,
  },
) {
  return {
    hostname: env.HOSTNAME || "localhost",
    port: Number.parseInt(env.PORT || "3030", 10),
  };
}
