import { rasterToPath } from "@/core/rasterToPath";

self.onmessage = ({ data }: MessageEvent<Parameters<typeof rasterToPath>>) => {
  self.postMessage(rasterToPath(...data));
};
