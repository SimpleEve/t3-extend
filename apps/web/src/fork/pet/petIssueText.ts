// fork: desktop pet. Plain-language reasons a pack was refused, for the import result.
import type { PetPackIssue } from "@t3tools/shared/petPack";
import type { Translator } from "@t3tools/client-runtime/i18n";

export function describePetIssue(issue: PetPackIssue, t: Translator): string {
  const where = issue.path === undefined ? "" : ` (${issue.path})`;
  switch (issue.code) {
    case "manifest-missing":
      return t("The folder has no pet.json.");
    case "manifest-invalid":
    case "unsupported-format":
    case "invalid-name":
    case "reaction-invalid":
    case "orb-invalid":
      return t("pet.json is not valid{where}.", { where });
    case "invalid-id":
      return t("The id must be lowercase letters, digits and dashes, 2 to 64 characters{where}.", {
        where,
      });
    case "id-reserved":
      return t("That id belongs to a built-in pet{where}.", { where });
    case "license-missing":
      return t("pet.json does not say what license the artwork is under{where}.", { where });
    case "license-file-missing":
      return t("The folder has no LICENSE file.");
    case "license-non-commercial":
      return t("Artwork that forbids commercial use is not accepted{where}.", { where });
    case "unsafe-path":
      return t("A path points outside the pack{where}.", { where });
    case "disallowed-file":
      return t("The pack contains a file that is not allowed{where}.", { where });
    case "wrong-extension":
      return t("A file has the wrong type{where}.", { where });
    case "file-missing":
      return t("A file the pack names is missing{where}.", { where });
    case "pack-too-large":
      return t("The pack is larger than 20 MB.");
    case "codex-atlas-size":
      return t(
        "A Codex pet sheet has 8 columns of 192×208 cells and 9 or 11 rows (1536×1872 or 1536×2288); this one is {size}{where}.",
        { size: issue.detail ?? "?", where },
      );
    case "invalid-atlas":
    case "atlas-size-mismatch":
      return t("The sprite sheet does not match the sizes in pet.json{where}.", { where });
    case "image-unreadable":
      return t("An image could not be read{where}.", { where });
    case "image-too-large":
      return t("An image is too large to load safely{where}.", { where });
    case "too-many-files":
      return t("The folder has too many files to be a pet pack.");
    case "read-failed":
      return t("The folder could not be read{where}.", { where });
    case "state-out-of-range":
    case "state-invalid":
    case "durations-mismatch":
      return t("An animation is set up wrongly{where}.", { where });
  }
}
