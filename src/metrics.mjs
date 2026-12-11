// Fixed read-only command. User input never becomes part of the remote command.
export const sampleCommand = `
printf '\\n__LAN_CPU__\\n'
head -n 1 /proc/stat 2>/dev/null
printf '\\n__LAN_GPU__\\n'
if command -v nvidia-smi >/dev/null 2>&1; then
  LC_ALL=C nvidia-smi --query-gpu=index,memory.used,memory.total,utilization.gpu,name --format=csv,noheader,nounits 2>/dev/null
  printf '\\n__LAN_GPU_STATUS__ %s\\n' "$?"
else
  printf '__LAN_GPU_STATUS__ 127\\n'
fi`;

function number(value) {
  const parsed = Number(value);
  return /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(parsed) ? parsed : null;
}

export function parseSample(stdout, previousCpu) {
  const sample = /(?:^|\n)__LAN_CPU__\r?\n([\s\S]*?)\r?\n?__LAN_GPU__\r?\n([\s\S]*?)__LAN_GPU_STATUS__ (\d+)/.exec(stdout);
  if (!sample) throw new Error('SSH 已连接，但采集输出无法识别。');
  const [, cpuOutput, gpuOutput, gpuStatus] = sample;
  // Linux includes guest time in user/nice, so only sum the first eight counters.
  const cpuFields = /^cpu\s+([\d \t]+)$/m.exec(cpuOutput.replaceAll('\r', ''));
  const counters = cpuFields?.[1].trim().split(/\s+/).slice(0, 8).map(Number);
  let cpu = null;
  let cpuPercent = null;
  if (counters?.length >= 4) {
    cpu = { total: counters.reduce((sum, value) => sum + value, 0), idle: counters[3] + (counters[4] ?? 0) };
    if (previousCpu && cpu.total > previousCpu.total && cpu.idle >= previousCpu.idle) {
      const total = cpu.total - previousCpu.total;
      cpuPercent = Math.round(Math.max(0, Math.min(1, 1 - (cpu.idle - previousCpu.idle) / total)) * 100);
    }
  }

  const gpus = [];
  let gpuMessage = '';
  if (gpuStatus === '0') {
    for (const line of gpuOutput.trim().split(/\r?\n/)) {
      const row = /^(\d+)\s*,\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*(.+)$/.exec(line.trim());
      if (!row) continue;
      const [, index, used, total, utilization, name] = row;
      gpus.push({ index: Number(index), name: name.trim().slice(0, 120), used: number(used.trim()), total: number(total.trim()), utilization: number(utilization.trim()) });
    }
    if (!gpus.length) gpuMessage = '未检测到可读的 NVIDIA GPU。';
  } else if (gpuStatus === '127') {
    gpuMessage = '远端没有 nvidia-smi，仍可查看 CPU。';
  } else {
    gpuMessage = 'nvidia-smi 读取失败，请检查远端 NVIDIA 驱动。';
  }
  return {
    cpu,
    metrics: { cpuPercent, cpuAvailable: cpu !== null, gpus, gpuMessage, sampledAt: Date.now() },
  };
}
