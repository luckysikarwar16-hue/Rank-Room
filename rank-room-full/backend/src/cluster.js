/* Cluster entrypoint: node src/cluster.js with CLUSTER_WORKERS=2+ */
require("dotenv").config();
const path = require("path");
const { startCluster } = require("./utils/loadBalancer");

startCluster({ entry: path.join(__dirname, "server.js") });
