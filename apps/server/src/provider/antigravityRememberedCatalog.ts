import {
  ServerProviderModel,
  ServerProviderSlashCommand,
  type AntigravityAuthMethod,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

// fork: only an agy session reports the models, and the health check never starts one, so the last
// answer is kept in the instance's profile. The file exists only while the sign-in that produced it
// is believed good: only a session writes it, and anything that says otherwise deletes it.

const FILE_NAME = "t3-catalog.json";

const SelectOption = Schema.Struct({
  value: Schema.String,
  name: Schema.String,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
// The fields of an ACP thinking-level option that building a model reads.
const ThinkingConfig = Schema.Struct({
  type: Schema.Literal("select"),
  id: Schema.String,
  name: Schema.String,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  category: Schema.optionalKey(Schema.NullOr(Schema.String)),
  currentValue: Schema.String,
  options: Schema.Union([
    Schema.Array(SelectOption),
    Schema.Array(
      Schema.Struct({
        groupId: Schema.String,
        name: Schema.String,
        options: Schema.Array(SelectOption),
      }),
    ),
  ]),
});

const RememberedCatalog = Schema.Struct({
  /** The saved account that was in use; null for an instance that keeps no account list. */
  account: Schema.NullOr(Schema.String),
  models: Schema.Array(ServerProviderModel),
  slashCommands: Schema.Array(ServerProviderSlashCommand),
  defaultModel: Schema.optional(Schema.String),
  /** Thinking options each model reported when selected; `null` means it has none. */
  thinkingLevels: Schema.Record(Schema.String, Schema.NullOr(ThinkingConfig)),
});
export type AntigravityRememberedCatalog = typeof RememberedCatalog.Type;

const CatalogFile = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    authMethod: Schema.String,
    /** The agy CLI's sign-in and the profile's own can be different Google accounts. */
    sharedLogin: Schema.Boolean,
    ...RememberedCatalog.fields,
  }),
);
const decodeCatalogFile = Schema.decodeUnknownOption(CatalogFile);
const encodeCatalogFile = Schema.encodeEffect(CatalogFile);

export const makeAntigravityCatalogFile = Effect.fn("makeAntigravityCatalogFile")(
  function* (input: {
    readonly profileDirectory: string;
    readonly authMethod: AntigravityAuthMethod;
    readonly sharedLogin: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const filePath = path.join(input.profileDirectory, FILE_NAME);

    const save = (catalog: AntigravityRememberedCatalog | undefined) =>
      (catalog === undefined
        ? fs.remove(filePath, { force: true })
        : encodeCatalogFile({
            version: 1,
            authMethod: input.authMethod,
            sharedLogin: input.sharedLogin,
            ...catalog,
          }).pipe(
            Effect.flatMap((contents) =>
              writeFileStringAtomically({ filePath, contents: `${contents}\n` }),
            ),
          )
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.catch((cause) =>
          Effect.logWarning("Could not save the Antigravity model list.", { cause }),
        ),
      );

    /**
     * What the last run left for this sign-in. A file of another sign-in, or a damaged one, is
     * deleted, so switching the setting back never brings it back to life.
     */
    const load = Effect.gen(function* () {
      const contents = yield* fs.readFileString(filePath).pipe(Effect.option);
      if (Option.isNone(contents)) return undefined;
      const file = decodeCatalogFile(contents.value);
      if (
        Option.isNone(file) ||
        file.value.authMethod !== input.authMethod ||
        file.value.sharedLogin !== input.sharedLogin
      ) {
        yield* save(undefined);
        return undefined;
      }
      const {
        version: _version,
        authMethod: _method,
        sharedLogin: _shared,
        ...catalog
      } = file.value;
      return catalog satisfies AntigravityRememberedCatalog;
    });

    return { load, save };
  },
);
