/** Current V8 heap usage in MB, for attaching to log entries. */
export default function reportHeapUsage() {
  const {heapTotal, heapUsed} = process.memoryUsage();
  return {
    heapTotalMB: Number((heapTotal / 1024 / 1024).toFixed(2)),
    heapUsedMB: Number((heapUsed / 1024 / 1024).toFixed(2)),
  };
}
