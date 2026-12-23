import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

// paste your Firebase config here (only here)
export const auth = getAuth(
  initializeApp({
    apiKey: "AIzaSyCPZudOhuJDa4KGDLWWfx6lVNDwFBrgaTQ",
    authDomain: "fluency-fetch.firebaseapp.com",
    projectId: "fluency-fetch",
    storageBucket: "fluency-fetch.firebasestorage.app",
    messagingSenderId: "471452627375",
    appId: "1:471452627375:web:404cb7d3450de7c321bf5a",
  }),
);
