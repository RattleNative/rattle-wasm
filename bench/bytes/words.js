import { count } from "./count.js";
import { post } from "./post.js";

export default post(32728, input => Response.json(count(input)));
