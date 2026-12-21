export default function reportHeapUsage() {
  const memoryUsage = process.memoryUsage();
  const heapTotalMB = (memoryUsage.heapTotal / 1024 / 1024).toFixed(2);
  const heapUsedMB = (memoryUsage.heapUsed / 1024 / 1024).toFixed(2);

  console.log(`Heap Total: ${heapTotalMB} MB`);
  console.log(`Heap Used: ${heapUsedMB} MB`);
}
