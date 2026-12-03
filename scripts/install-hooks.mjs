// Runs on `npm install` (the "prepare" script): points git at the repo's .githooks folder.
// Never fails the install, e.g. when the code was downloaded as a ZIP without git.
import { execSync } from "node:child_process";
try {
  execSync("git rev-parse --is-inside-work-tree", { stdio: "ignore" });
  execSync("git config core.hooksPath .githooks", { stdio: "ignore" });
  console.log("git hooks installed (.githooks)");
} catch {
  // Not a git checkout, or git isn't installed: nothing to do.
}
