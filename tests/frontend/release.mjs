// The release script's version choice and changelog move, without git.
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const { nextVersion, moveUnreleased } = await import(
  pathToFileURL(path.join(ROOT, "scripts/release.mjs")).href
);
const check = (what, ok) => {
  if (!ok) {
    console.error("FAILED: " + what);
    process.exit(1);
  }
};
const throws = (f) => {
  try {
    f();
    return false;
  } catch (e) {
    return true;
  }
};

check(
  "the next minor",
  nextVersion("0.39.0", ["0.38.0", "0.39.0"]) === "0.40.0",
);
check(
  "a version set in a pull request is released as it is",
  nextVersion("1.0.0", ["0.38.0", "0.39.0"]) === "1.0.0",
);
check(
  "a version not above the latest is refused",
  throws(() => nextVersion("0.38.5", ["0.39.0"])),
);
check(
  "no tags yet: the manifest's version",
  nextVersion("0.1.0", []) === "0.1.0",
);

const LOG =
  "# Changelog\n\n## Unreleased\n\n### Fixed\n\n- A fix.\n\n## [0.39.0] - 2026-12-01\n\n- Old.\n";
const moved = moveUnreleased(LOG, "0.40.0", "2026-12-05");
check(
  "the notes are the Unreleased section",
  moved.notes === "### Fixed\n\n- A fix.",
);
check(
  "moved under a dated heading, Unreleased left empty",
  moved.changelog ===
    "# Changelog\n\n## Unreleased\n\n## [0.40.0] - 2026-12-05\n\n### Fixed\n\n- A fix.\n\n## [0.39.0] - 2026-12-01\n\n- Old.\n",
);
const empty = moveUnreleased(
  "# Changelog\n\n## Unreleased\n\n## [0.39.0] - 2026-12-01\n\n- Old.\n",
  "0.40.0",
  "2026-12-05",
);
check("an empty section says so", empty.notes === "- Internal changes only.");
check(
  "under its heading too",
  empty.changelog.includes(
    "## [0.40.0] - 2026-12-05\n\n- Internal changes only.\n\n## [0.39.0]",
  ),
);
const last = moveUnreleased(
  "# Changelog\n\n## Unreleased\n\n- First.\n",
  "0.1.0",
  "2026-01-01",
);
check(
  "the last section",
  last.notes === "- First." &&
    last.changelog ===
      "# Changelog\n\n## Unreleased\n\n## [0.1.0] - 2026-01-01\n\n- First.\n",
);
console.log("ok");
