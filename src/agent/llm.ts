import OpenAI from "openai";
import { config } from "../config.ts";

export const llm = new OpenAI({
  apiKey: config.openai.apiKey || "missing",
  baseURL: config.openai.baseURL,
});
