import { defineRailway, github, project, service, volume } from "railway/iac";

export default defineRailway(() => {
  const data = volume("traillog-data", {
    sizeMB: 512,
  });

  const server = service("traillog-server", {
    source: github("Mohan1Krishna/TrailLog", {
      branch: "feat/traillog-phone-checkpoint",
      rootDirectory: "apps/server",
    }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "Dockerfile",
      watchPatterns: ["apps/server/**"],
    },
    start: "node src/index.js",
    healthcheck: "/health",
    volumeMounts: {
      "/data": data,
    },
    env: {
      HOST: "0.0.0.0",
      TRAILLOG_DATA_DIR: "/data",
      NODE_ENV: "production",
    },
  });

  return project("traillog", {
    resources: [server, data],
  });
});
