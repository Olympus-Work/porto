import axios from 'axios';

export const apiClient = axios.create({
  baseURL: import.meta.env.DEV ? 'http://localhost:3002/api' : '/api',
});

apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('porto-token-v1');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Response interceptor to handle unauthorized errors
apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    // Log out only when signed in (a token was sent, or a user is stored with no
    // token). A 401 from /auth/login on the login page must reach the form so it
    // can show the wrong-password error.
    if (
      error.response?.status === 401 &&
      (error.config?.headers?.Authorization || localStorage.getItem('porto-user-v1'))
    ) {
      localStorage.removeItem('porto-token-v1');
      localStorage.removeItem('porto-user-v1');
      window.location.reload();
    }
    return Promise.reject(error);
  },
);
