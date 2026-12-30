import type { Client, ListHumanWorkTasksParams } from "../client";
import type {
  DtoAnswerHumanWorkTaskRequest,
  DtoHumanWorkTaskAnswer,
  DtoHumanWorkTaskDetail,
  DtoHumanWorkTaskList,
  DtoHumanWorkTaskMoveResult,
  DtoReassignHumanWorkTaskRequest,
  DtoReleaseHumanWorkTaskRequest,
  DtoTakeHumanWorkTaskRequest,
  DtoWorkflowRunMoveReason,
  DtoWorkflowRunMoveRunResult,
  DtoWorkflowRunSendBackStep,
} from "../models";
import { failure, failureFrom, type OaizResponse } from "./response";

/** A task from `list` or `get`, or an object with its IDs. */
export interface OaizTaskRef {
  /** The task ID. */
  uuid: string;
  /** The workflow ID. */
  workflowId?: string;
  /** The workflow run trace ID. */
  workflowTraceId: string;
}

/** Whether a task's run can be sent back, the earlier steps it can go to, and the version ID `sendBack` needs. */
export interface OaizTaskSendBackPreview {
  /** Whether this run can be sent back now. */
  canSendBack: boolean;
  /** Why the run cannot be sent back when `canSendBack` is false. */
  reason?: DtoWorkflowRunMoveReason;
  /** Earlier steps on the run's path, nearest first. Offer them only when `canSendBack` is true. */
  steps: DtoWorkflowRunSendBackStep[];
  /** The run's workflow version ID, passed to `sendBack`. */
  workflowVersionId: string;
}

/** Options for sending a task's waiting run back to an earlier step. */
export interface OaizTaskSendBackOptions {
  /** The earlier step's job ID, from `sendBackSteps`. */
  step: string;
  /** The run's workflow version ID, from `sendBackSteps`. */
  workflowVersionId: string;
  /** Idempotency UUID so a repeated request is safe; defaults to a fresh UUID. */
  requestId?: string;
}

/**
 * Works with the Human work tasks of the person signed in to the app: their own tasks and their
 * Teams' tasks, from workflows the app can view.
 */
export class OaizTasks {
  /** @internal */
  constructor(private readonly client: Client) {}

  /**
   * Lists one page of Human work tasks visible to the signed-in person. `view` is `mine`, `teams`,
   * `all` (every open task, the default) or `done`; `sort` is `oldest` or `newest`. Never throws.
   */
  async list(params?: ListHumanWorkTasksParams): Promise<OaizResponse<DtoHumanWorkTaskList>> {
    try {
      const data = await this.client.listHumanWorkTasks(params);
      return { data, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /** Reads one Human work task with its instructions, answer fields and caller permissions. Never throws. */
  async get(taskId: string): Promise<OaizResponse<DtoHumanWorkTaskDetail>> {
    try {
      const data = await this.client.getHumanWorkTask(taskId);
      return { data, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /** Claims an open Team-assigned task so the signed-in person can answer it. Never throws. */
  async take(
    taskId: string,
    body: DtoTakeHumanWorkTaskRequest,
  ): Promise<OaizResponse<DtoHumanWorkTaskMoveResult>> {
    try {
      const data = await this.client.takeHumanWorkTask(taskId, body);
      return { data, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /**
   * Submits one of the task's `outcomes`, with `answers` keyed as in its `answerFields`. The error code
   * `human-work-task-completion-unconfirmed` means that the answer is stored. Never throws.
   */
  async answer(
    taskId: string,
    body: DtoAnswerHumanWorkTaskRequest,
  ): Promise<OaizResponse<DtoHumanWorkTaskAnswer>> {
    try {
      const data = await this.client.answerHumanWorkTask(taskId, body);
      return { data, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /** Releases a taken task back to its Team queue. Never throws. */
  async release(
    taskId: string,
    body: DtoReleaseHumanWorkTaskRequest,
  ): Promise<OaizResponse<DtoHumanWorkTaskMoveResult>> {
    try {
      const data = await this.client.releaseHumanWorkTask(taskId, body);
      return { data, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /** Reassigns an open task to another person or Team, but not to an App user or the caller. Never throws. */
  async reassign(
    taskId: string,
    body: DtoReassignHumanWorkTaskRequest,
  ): Promise<OaizResponse<DtoHumanWorkTaskMoveResult>> {
    try {
      const data = await this.client.reassignHumanWorkTask(taskId, body);
      return { data, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /**
   * Previews sending a task's waiting run back to an earlier step on its own workflow version.
   * Returns whether the run can go back, the reason when not, the earlier steps, and the
   * `workflowVersionId` that `sendBack` needs. Never throws.
   */
  async sendBackSteps(task: OaizTaskRef): Promise<OaizResponse<OaizTaskSendBackPreview>> {
    const { workflowId } = task;
    if (!workflowId) {
      return failure(0, {
        message: "Task has no workflow.",
        code: "workflow-uuid-required",
        hints: [],
      });
    }
    try {
      const preview = await this.client.previewWorkflowRunMove(workflowId, {
        workflowTraceIds: [task.workflowTraceId],
        sendBack: true,
      });
      const run = preview.runs?.[0];
      if (!run) {
        return failure(0, {
          message: "Unexpected send-back preview response.",
          code: "",
          hints: [],
        });
      }
      const { workflowVersionId } = preview.targetVersion;
      // Core previews the wait where the run is now, which can be a later task or approval than `task`.
      const waitId = run.humanWorkTaskId ?? run.approvalId;
      const data: OaizTaskSendBackPreview =
        waitId !== undefined && waitId !== task.uuid
          ? { canSendBack: false, reason: "changedSinceReview", steps: [], workflowVersionId }
          : {
              canSendBack: run.result === "canMove",
              ...(run.reason !== undefined ? { reason: run.reason } : {}),
              steps: run.sendBackSteps ?? [],
              workflowVersionId,
            };
      return { data, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /**
   * Sends a task's waiting run back to an earlier step on its own workflow version. When the run
   * did not go back, `data.result` is `stayed` and `data.reason` says why. Pass `requestId` to
   * repeat the same request safely; a fresh UUID is used by default. Never throws.
   */
  async sendBack(
    task: OaizTaskRef,
    options: OaizTaskSendBackOptions,
  ): Promise<OaizResponse<DtoWorkflowRunMoveRunResult>> {
    const { workflowId } = task;
    if (!workflowId) {
      return failure(0, {
        message: "Task has no workflow.",
        code: "workflow-uuid-required",
        hints: [],
      });
    }
    try {
      const response = await this.client.moveWorkflowRuns(
        workflowId,
        {
          requestUuid: options.requestId ?? crypto.randomUUID(),
          targetWorkflowVersionId: options.workflowVersionId,
          targetJobId: options.step,
          runs: [
            {
              workflowTraceId: task.workflowTraceId,
              humanWorkTaskId: task.uuid,
            },
          ],
        },
        // Core bounds this request with its own budget; the client default timeout is shorter.
        { timeoutMs: 0 },
      );
      const run = response.runs?.[0];
      if (!run) {
        return failure(0, {
          message: "Unexpected send-back response.",
          code: "",
          hints: [],
        });
      }
      return { data: run, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }
}
