import type * as models from "./index";

export interface DtoHumanWorkTaskAnswer {
  outcome: string;
  revision: number;
  status: models.DtoHumanWorkTaskStatus;
  uuid: string;
}
