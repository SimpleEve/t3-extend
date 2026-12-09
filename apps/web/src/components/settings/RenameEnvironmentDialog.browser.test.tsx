import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  connectionRegistrationCatalogEntry,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { DeviceKeysError, EnvironmentId, type DevicesStatus } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const mocks = vi.hoisted(() => ({
  status: null as unknown,
  entry: null as unknown,
  updateSettings: vi.fn(),
  renameEverywhere: vi.fn(),
  resetName: vi.fn(),
  refreshStatus: vi.fn(),
}));

vi.mock(import("~/fork/deviceKeysStore"), async (original) => ({
  ...(await original()),
  devicesStatus: (() => mocks.status) as never,
  devicesCommands: {
    renameEverywhere: "renameEverywhere",
    resetName: "resetName",
  } as never,
  refreshDevicesStatus: mocks.refreshStatus,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => "environment-primary") as never,
  useEnvironment: (() => ({ entry: mocks.entry })) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: (() => mocks.updateSettings) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: string) =>
    mocks[command as "renameEverywhere" | "resetName"]) as never,
}));

import { RenameEnvironmentDialog } from "./RenameEnvironmentDialog";

const env = (id: string) => EnvironmentId.make(id);

const deviceEntry = (environmentId: string, deviceId: string) =>
  connectionRegistrationCatalogEntry(
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({
        environmentId: env(environmentId),
        label: "Mac mini",
        connectionId: `t3x-device:${deviceId}`,
      }),
      profile: new BearerConnectionProfile({
        connectionId: `t3x-device:${deviceId}`,
        environmentId: env(environmentId),
        label: "Mac mini",
        httpBaseUrl: "https://mini.example.test/",
        wsBaseUrl: "wss://mini.example.test/",
        authorization: "t3x-device",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );

const primaryEntry = () => ({
  target: new PrimaryConnectionTarget({
    environmentId: env("environment-primary"),
    label: "Studio",
    httpBaseUrl: "http://127.0.0.1:3773/",
    wsBaseUrl: "ws://127.0.0.1:3773/",
  }),
  profile: Option.none(),
  enabled: true,
});

const status = (overrides: Partial<DevicesStatus> = {}): DevicesStatus => ({
  state: "joined",
  registryOrigin: "https://t3.example.test",
  registryHost: "t3.example.test",
  deviceId: "device-primary",
  name: "Studio",
  url: "https://studio.t3.example.test",
  tunnel: { status: "disabled", lastError: null },
  fetchedAt: 1,
  staleness: "fresh",
  ...overrides,
});

const serverConfig = {
  environment: { capabilities: { environmentName: true } },
} as never;

function setup(input: { status?: DevicesStatus | null; hosted?: boolean } = {}) {
  mocks.status = Atom.make(
    AsyncResult.success(input.status === undefined ? status() : input.status),
  );
  mocks.entry =
    input.hosted === true ? deviceEntry("environment-mini", "device-mini") : primaryEntry();
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockImplementation((_input: unknown, options: { onSaved: () => void }) => {
    options.onSaved();
    return Promise.resolve(true);
  });
  mocks.renameEverywhere.mockReset();
  mocks.renameEverywhere.mockResolvedValue(
    AsyncResult.success({ id: "device", name: "n", environment: "synced" }),
  );
  mocks.resetName.mockReset();
  mocks.resetName.mockResolvedValue(
    AsyncResult.success({ id: "device", name: "n", environment: "synced" }),
  );
  mocks.refreshStatus.mockReset();
}

const target = (environmentId: string, label = "Mac mini") =>
  ({ environmentId: env(environmentId), label, serverConfig }) as const;

async function openDialog(environmentId: string, label?: string) {
  return render(
    <AppAtomRegistryProvider>
      <RenameEnvironmentDialog open onOpenChange={() => {}} target={target(environmentId, label)} />
    </AppAtomRegistryProvider>,
  );
}

const nameInput = () => page.getByRole("textbox", { name: "Name" });
const saveButton = () => page.getByRole("button", { name: "Save" });

describe("renaming an environment that is a computer on your server", () => {
  it("caps the name at the registry's 40 characters", async () => {
    setup({ hosted: true });
    await using _screen = await openDialog("environment-mini");
    await nameInput().fill("A".repeat(45));
    await expect.element(nameInput()).toHaveValue("A".repeat(40));
  });

  it("renames it through your server instead of its own settings", async () => {
    setup({ hosted: true });
    await using _screen = await openDialog("environment-mini");
    mocks.renameEverywhere.mockResolvedValue(
      AsyncResult.success({ id: "device-mini", name: "Mini", environment: "pending" }),
    );
    await nameInput().fill("Mini");
    await userEvent.click(saveButton());
    await vi.waitFor(() => expect(mocks.renameEverywhere).toHaveBeenCalledTimes(1));
    expect(mocks.renameEverywhere.mock.calls[0]![0]).toEqual({
      environmentId: "environment-primary",
      input: { deviceId: "device-mini", name: "Mini" },
    });
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("shows the server's refusal instead of reporting success", async () => {
    setup({ hosted: true });
    await using _screen = await openDialog("environment-mini");
    mocks.renameEverywhere.mockResolvedValue(
      AsyncResult.fail(
        new DeviceKeysError({
          reason: "registry_rejected",
          message: "The server did not accept the request.",
          registryCode: "name_taken",
        }),
      ) as never,
    );
    await nameInput().fill("Mini");
    await userEvent.click(saveButton());
    await expect
      .element(page.getByText("That name is already used by another device."))
      .toBeVisible();
    await expect.element(nameInput()).toBeVisible();
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("renames this server's own computer through the server once it has joined", async () => {
    setup({ hosted: false });
    await using _screen = await openDialog("environment-primary", "Studio");
    await nameInput().fill("Studio Mac");
    await userEvent.click(saveButton());
    await vi.waitFor(() => expect(mocks.renameEverywhere).toHaveBeenCalledTimes(1));
    expect(mocks.renameEverywhere.mock.calls[0]![0]).toEqual({
      environmentId: "environment-primary",
      input: { deviceId: "device-primary", name: "Studio Mac" },
    });
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("changes its own settings when it has not joined a server", async () => {
    setup({ hosted: false, status: status({ state: "not_joined", deviceId: null, name: null }) });
    await using _screen = await openDialog("environment-primary", "Studio");
    await nameInput().fill("Studio Mac");
    await userEvent.click(saveButton());
    await vi.waitFor(() => expect(mocks.updateSettings).toHaveBeenCalledTimes(1));
    expect(mocks.updateSettings.mock.calls[0]![0]).toEqual({ environmentName: "Studio Mac" });
    expect(mocks.renameEverywhere).not.toHaveBeenCalled();
  });
});
