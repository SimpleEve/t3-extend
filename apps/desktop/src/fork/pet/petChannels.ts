// Kept free of imports: the sandboxed preload bundles this file.
export const PET_GET_INIT_CHANNEL = "t3x:pet:get-init";
export const PET_GET_PACK_FILE_CHANNEL = "t3x:pet:get-pack-file";
export const PET_SET_INTERACTIVE_CHANNEL = "t3x:pet:set-interactive";
export const PET_DRAG_START_CHANNEL = "t3x:pet:drag-start";
export const PET_DRAG_MOVE_CHANNEL = "t3x:pet:drag-move";
export const PET_DRAG_END_CHANNEL = "t3x:pet:drag-end";
export const PET_RESIZE_START_CHANNEL = "t3x:pet:resize-start";
export const PET_RESIZE_MOVE_CHANNEL = "t3x:pet:resize-move";
export const PET_RESIZE_END_CHANNEL = "t3x:pet:resize-end";
export const PET_SHOW_MENU_CHANNEL = "t3x:pet:show-menu";
export const PET_OPEN_THREAD_CHANNEL = "t3x:pet:open-thread";
export const PET_OPEN_APP_CHANNEL = "t3x:pet:open-app";
export const PET_SET_MODE_CHANNEL = "t3x:pet:set-mode";
export const PET_TOGGLE_CHANNEL = "t3x:pet:toggle";
export const PET_REPORT_STATUS_CHANNEL = "t3x:pet:report-status";
export const PET_PUBLISH_STATUS_CHANNEL = "t3x:pet:publish-status";
export const PET_TAKE_PENDING_ACTION_CHANNEL = "t3x:pet:take-pending-action";
export const PET_GET_SETTINGS_CHANNEL = "t3x:pet:get-settings";
export const PET_UPDATE_SETTINGS_CHANNEL = "t3x:pet:update-settings";
export const PET_LIST_PACKS_CHANNEL = "t3x:pet:list-packs";
export const PET_GET_PACK_PREVIEW_CHANNEL = "t3x:pet:get-pack-preview";
export const PET_IMPORT_PACK_CHANNEL = "t3x:pet:import-pack";
export const PET_REMOVE_PACK_CHANNEL = "t3x:pet:remove-pack";
export const PET_EVENT_CHANNEL = "t3x:pet:event";
export const PET_SETTINGS_CHANGED_CHANNEL = "t3x:pet:settings-changed";
// Mirrors PET_BRIDGE_GLOBAL in @t3tools/shared/desktopPet, which the preload cannot require.
export const PET_BRIDGE_GLOBAL = "t3xPetBridge";
