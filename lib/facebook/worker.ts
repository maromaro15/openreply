/**
 * The Facebook worker: consumes "facebook-processing" only.
 *
 * Unlike the Instagram dispatcher, an unknown job name is reported and
 * dropped, never run as a comment: a job this version does not know (from a
 * newer web container during a rolling update, say) must not send anything.
 */
import { Worker, type Job } from "bullmq";
import { getRedisConnection } from "@/lib/queue/client";
import { processCommentJob } from "./comments";
import { getFacebookWorkerConcurrency } from "./env";
import { ALERT_BACKOFF_TYPE, alertBackoff, processAlertJob } from "@/lib/alerts/dispatch";
import { processBotReplyJob } from "./bot-reply";
import { processBotResumeJob } from "./bot-resume";
import { recordFacebookWorkerAlert } from "./health";
import { processMessageJob } from "./messages";
import { processTranscribeJob } from "./transcription";
import { processRecognizeJob } from "./image-recognition";
import { processPostsJob } from "@/lib/knowledge/jobs/posts";
import { processConversationsJob } from "@/lib/knowledge/jobs/conversations";
import { processLearnJob } from "@/lib/knowledge/jobs/learn";
import { processOwnerAnswerJob, processOwnerHandoffJob, processOwnerRemindJob, processOwnerTeamJob } from "@/lib/questions/jobs";
import {
  ALERT_SEND_JOB,
  FACEBOOK_QUEUE,
  FB_BOT_REPLY_JOB,
  FB_BOT_RESUME_JOB,
  FB_COMMENT_JOB,
  FB_MESSAGE_JOB,
  FB_TRANSCRIBE_JOB,
  FB_RECOGNIZE_JOB,
  KB_CONVERSATIONS_JOB,
  KB_LEARN_JOB,
  KB_POSTS_JOB,
  OWNER_ANSWER_JOB,
  OWNER_HANDOFF_JOB,
  OWNER_REMIND_JOB,
  OWNER_TEAM_JOB,
  type OwnerQuestionJob,
  type AlertSendJob,
  type FacebookBotReplyJob,
  type FacebookBotResumeJob,
  type FacebookCommentJob,
  type FacebookJob,
  type FacebookMessageJob,
  type FacebookTranscribeJob,
  type FacebookRecognizeJob,
  type KnowledgeConversationsJob,
  type KnowledgeLearnJob,
  type KnowledgePostsJob,
} from "./queue";

export async function dispatchFacebookJob(job: Job<FacebookJob>): Promise<string> {
  switch (job.name) {
    case FB_COMMENT_JOB:
      return processCommentJob(job as Job<FacebookCommentJob>);
    case FB_MESSAGE_JOB:
      return processMessageJob(job as Job<FacebookMessageJob>);
    case FB_BOT_REPLY_JOB:
      return processBotReplyJob(job as Job<FacebookBotReplyJob>);
    case FB_BOT_RESUME_JOB:
      return processBotResumeJob(job as Job<FacebookBotResumeJob>);
    case FB_TRANSCRIBE_JOB:
      return processTranscribeJob(job as Job<FacebookTranscribeJob>);
    case FB_RECOGNIZE_JOB:
      return processRecognizeJob(job as Job<FacebookRecognizeJob>);
    case ALERT_SEND_JOB:
      return processAlertJob(job as Job<AlertSendJob>);
    case KB_POSTS_JOB:
      return processPostsJob(job as Job<KnowledgePostsJob>);
    case KB_CONVERSATIONS_JOB:
      return processConversationsJob(job as Job<KnowledgeConversationsJob>);
    case KB_LEARN_JOB:
      return processLearnJob(job as Job<KnowledgeLearnJob>);
    case OWNER_ANSWER_JOB:
      return processOwnerAnswerJob(job as Job<OwnerQuestionJob>);
    case OWNER_REMIND_JOB:
      return processOwnerRemindJob(job as Job<OwnerQuestionJob>);
    case OWNER_HANDOFF_JOB:
      return processOwnerHandoffJob(job as Job<OwnerQuestionJob>);
    case OWNER_TEAM_JOB:
      return processOwnerTeamJob(job as Job<OwnerQuestionJob>);
    default:
      console.warn(`[Facebook worker] Unknown job "${job.name}" (${job.id}) skipped`);
      return "unknown_job";
  }
}

export function createFacebookWorker(): Worker<FacebookJob> {
  const worker = new Worker<FacebookJob>(FACEBOOK_QUEUE, dispatchFacebookJob, {
    connection: getRedisConnection(),
    concurrency: getFacebookWorkerConcurrency(),
    settings: {
      // Alerts wait for Telegram's retry_after; other jobs use built-in backoffs.
      backoffStrategy: (attemptsMade, type, err) =>
        type === ALERT_BACKOFF_TYPE ? alertBackoff(attemptsMade, err) : Math.min(60_000 * 2 ** (attemptsMade - 1), 30 * 60_000),
    },
  });

  worker.on("completed", (job, result) => {
    console.log(`[Facebook worker] ${job.name} ${job.id}: ${String(result)}`);
  });

  worker.on("failed", (job, error) => {
    console.error(`[Facebook worker] ${job?.name} ${job?.id} failed (attempt ${job?.attemptsMade}):`, error.message);
    void recordFacebookWorkerAlert({
      message: error.message,
      jobId: job?.id,
      jobName: job?.name,
    }).catch(() => {});
  });

  worker.on("error", (error) => {
    console.error("[Facebook worker] Worker error:", error.message);
  });

  return worker;
}
