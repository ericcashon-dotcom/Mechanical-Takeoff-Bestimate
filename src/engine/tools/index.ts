/** The tools of the bare slice and what a host needs to make them (docs/ARCHITECTURE.md section 10). */
export type { Tool, ToolId, ToolKeyEvent } from './tool';
export { NO_SCALE_MESSAGE } from './host';
export type { HintedTool, ToolHost, ToolRefusal } from './host';
export { CALIBRATE_HINT_ASKING, CALIBRATE_HINT_FIRST, CALIBRATE_HINT_SECOND, CALIBRATE_OFF_SHEET_MESSAGE, createCalibrateTool } from './calibrate';
export type { CalibrateTool, CalibrateToolOptions, CalibrateToolState, CalibrationAnswer, CalibrationRequest } from './calibrate';
export { DRAW_HINT_DRAWING, DRAW_HINT_START, MIN_CLICK_SPACING_CSS_PX, createDrawRunTool, previewReadout } from './drawRun';
export type { DrawRunTool, DrawRunToolState } from './drawRun';
export { angleFromHorizontalDeg, formatAngle, readoutText, turnOffPreviousDeg } from './readout';
