/**
 * 哈希校验与媒体写入的进程内互斥。
 * 单进程部署下，校验需要阻止替换和转码切换改写同一批磁盘/记录；
 * 写入方共享同一队列，避免“读旧文件、写回旧哈希”。
 */
let queue = Promise.resolve();
let verifying = false;
let verificationQueued = false;

function acquire() {
  let release;
  const next = new Promise((resolve) => { release = resolve; });
  const previous = queue;
  queue = previous.then(() => next);
  return previous.then(() => release);
}

export function isHashVerificationRunning() {
  return verifying;
}

/** 同一时间只允许一个校验任务；已在运行/排队时返回 null。 */
export async function withHashVerification(task) {
  if (verifying || verificationQueued) return null;
  verificationQueued = true;
  const release = await acquire();
  try {
    if (verifying) return null;
    verifying = true;
    return await task();
  } finally {
    verifying = false;
    verificationQueued = false;
    release();
  }
}

/**
 * 媒体写入（替换、转码提交）与校验互斥。
 * rejectIfVerifying：替换请求遇到校验时立即失败，而不是排队等待。
 */
export async function withMediaWrite(task, { rejectIfVerifying = false } = {}) {
  if (rejectIfVerifying && (verifying || verificationQueued)) return null;
  const release = await acquire();
  try {
    if (rejectIfVerifying && verifying) return null;
    return await task();
  } finally {
    release();
  }
}
