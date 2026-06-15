import { createHash } from "node:crypto";
import { TaskSample } from "../types";

export interface ClusterDecision {
  clusterId: string;
  clusterKey: string;
}

export interface Classifier {
  classify(sample: TaskSample): Promise<ClusterDecision>;
}

export class RuleBasedClassifier implements Classifier {
  async classify(sample: TaskSample): Promise<ClusterDecision> {
    const clusterKey = `${sample.agent}:${sample.workspace_hash}:${sample.task_type}`;
    return {
      clusterKey,
      clusterId: createHash("sha1").update(clusterKey).digest("hex").slice(0, 16)
    };
  }
}
