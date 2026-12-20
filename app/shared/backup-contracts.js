/** Backup protocol shared by HTTP, jobs, tests and the maintenance UI. */
export const BACKUP_FORMAT = "artdatabase-backup";
export const BACKUP_FORMAT_VERSION = 1;
export const JOB_STATES = Object.freeze([
  "receiving", "validating", "awaiting_confirmation", "waiting_for_quiescence",
  "checking_storage", "exporting", "backing_up", "staging_media", "applying",
  "verifying_result", "completed", "failed", "recovery_required",
]);
export const TERMINAL_STATES = Object.freeze(["completed", "failed"]);
export const STAGE_LABELS = Object.freeze({
  idle: "可以正常使用", waiting_for_quiescence: "等待正在进行的操作和视频转码结束",
  checking_storage: "检查备份存储空间", receiving: "接收备份文件", validating: "校验备份",
  awaiting_confirmation: "等待确认", exporting: "打包备份", backing_up: "保存覆盖前备份",
  staging_media: "准备素材文件", applying: "写入项目数据", verifying_result: "核对执行结果",
  completed: "已完成", failed: "未完成", recovery_required: "等待安全恢复",
});
export const BACKUP_TABLES = Object.freeze([
  "projects", "project_dimensions", "assets", "asset_tags", "tags", "project_assets",
  "asset_dimension_values", "preview_pages", "preview_page_assets", "preview_dimensions",
  "preview_dimension_values", "canvases", "canvas_items",
]);
export const BACKUP_DEFAULTS = Object.freeze({
  retentionDays: 7, diskReserveBytes: 1024 ** 3, recentJobs: 100,
  pollMs: 2000, backgroundPollMs: 10000,
});
export const BACKUP_CODES = Object.freeze({
  maintenance: "MAINTENANCE", busy: "BACKUP_JOB_BUSY", unavailable: "BACKUP_NOT_IMPLEMENTED",
  stale: "IMPORT_REPORT_STALE", epoch: "DATA_EPOCH_MISMATCH",
});

/** newAssets counts new asset records; reusedAssets counts records whose original blob file reused existing/staged content.
 * @typedef {{id: string, kind: string, state: string, stage: string, createdAt: string,
 * updatedAt: string, processedBytes: number, totalBytes?: number, errorCode?: string,
 * result?: {jobFreeBytes?: number, mediaFreeBytes?: number, reserveBytes?: number, newAssets?:number,
 * reusedAssets?:number,newProjects?:number,overwrittenProjects?:number,skippedProjects?:number,noChanges?:boolean,dataEpoch?:string},
 * errorMessage?:string,downloadUrl?:string,beforeUrl?:string,expiresAt?:string,
 * summary?:{warnings?:{excludedTrash?:number,excludedExamples?:number,detachedFrameItems?:number,droppedLegacyDimensionValues?:number,cleanupFailed?:boolean},counts?:Object<string,number>},
 * report?: {version:string,assetCount:number,duplicateCount:number,trashedDuplicates:number,orphanCount:number,unusedTagCount:number,
 * projects:Array<{id:string,name:string,description:string,updatedAt:string,contentUpdatedAt:string,pageCount:number,dimensionCount:number,canvasCount:number,pageRevision:number,archivedAt?:string,assetCount:number,defaultAction:string,
 * candidates:Array<{id:string,name:string,description:string,updatedAt:string,contentUpdatedAt:string,pageCount:number,dimensionCount:number,canvasCount:number,pageRevision:number,assetCount:number,match:string}>}>}}} BackupJob */
/** @typedef {{active: boolean, phase: string, since: string|null, jobId?: string, dataEpoch?: string, stale?: boolean}} MaintenanceStatus */
