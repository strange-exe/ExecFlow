/// <reference types="node" />
// Part 1 of cpp-steps-values.test.ts's every-example check, in a file of its own so that vitest runs
// it beside part 2 (__fixtures__/cpp-examples.ts says why).
import { describe } from "vitest";
import { valuesExamplesCheck } from "./__fixtures__/cpp-examples";

describe("values: compiled and run", () => valuesExamplesCheck(1, 2));
