import type * as models from "./index";

export interface DtoHttpValidationError {
  errors?: models.DtoValidationError[];
  message: string;
  slug: string;
}
