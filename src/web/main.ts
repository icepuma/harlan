import { createApp } from "vue";
import { VueQueryPlugin } from "@tanstack/vue-query";
import "@xterm/xterm/css/xterm.css";
import App from "./App.vue";
import { queryClient } from "./query";

createApp(App).use(VueQueryPlugin, { queryClient }).mount("#app");
