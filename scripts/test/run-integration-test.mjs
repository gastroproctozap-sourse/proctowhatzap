import { spawnSync } from "node:child_process";
import { integrationAuthorizationError, integrationTests } from "./safe-test-manifest.mjs";

const name = process.argv[2];
const error = integrationAuthorizationError(name, process.env);
if (error) {
  console.error(error);
  console.error(`Available integrations: ${Object.keys(integrationTests).join(", ")}.`);
  process.exitCode = 1;
} else {
  const integration = integrationTests[name];
  if (integration.manual) {
    console.error(`${integration.description} This SQL test is not run by the Node integration runner.`);
    console.error(`After explicit authorization, run: psql -v WA_AKG_ALLOW_INTEGRATION_TESTS=true -v WA_AKG_ALLOW_PERSISTENT_TEST_WRITES=true -f ${integration.file}`);
    process.exitCode = 1;
  } else {
    console.log(`Running explicitly authorized integration: ${integration.description}`);
    const result = spawnSync(process.execPath, ["--import", "tsx", "--test", integration.file], {
      cwd: process.cwd(),
      env: process.env,
      stdio: "inherit",
    });
    if (result.error) {
      console.error("Could not start the authorized integration test.");
      process.exitCode = 1;
    } else {
      process.exitCode = result.status ?? 1;
    }
  }
}
