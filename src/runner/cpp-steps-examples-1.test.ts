/// <reference types="node" />
// Part 1 of cpp-steps.test.ts's every-example check, in a file of its own so that vitest runs it
// beside part 2 (__fixtures__/cpp-examples.ts says why).
import { describe } from "vitest";
import { stepsExamplesCheck } from "./__fixtures__/cpp-examples";

describe("run with steps: compiled and run", () => stepsExamplesCheck(1, 2));
