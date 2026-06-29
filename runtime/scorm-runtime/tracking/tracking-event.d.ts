export type TrackingVerb =
  | 'started'
  | 'experienced'
  | 'answered'
  | 'completed'
  | 'passed'
  | 'failed'
  | 'scored'
  | 'played'
  | 'paused'
  | 'seeked'
  | 'progressed'
  | 'initialized'
  | 'terminated';

export type TrackingObjectType =
  | 'course'
  | 'chapter'
  | 'scene'
  | 'interaction'
  | 'quiz'
  | 'video'
  | 'audio'
  | 'resource';

export type TrackingSource = 'interaction' | 'lifecycle' | 'media';

export interface TrackingEvent {
  id: string;
  sequence: number;
  verb: TrackingVerb;
  object: {
    id: string;
    type: TrackingObjectType;
    name?: string;
  };
  result?: {
    success?: boolean;
    completion?: boolean;
    score?: { raw?: number; min?: number; max?: number; scaled?: number };
    response?: string;
    durationSeconds?: number;
  };
  context: {
    courseId: string;
    chapterId: string;
    sceneId: string;
    registration: string;
    resume?: { key?: string; state?: unknown };
    extensions?: Record<string, unknown>;
  };
  source: TrackingSource;
  timestamp: string;
}

export interface Tracker {
  emit(event: TrackingEvent): Promise<void> | void;
}
