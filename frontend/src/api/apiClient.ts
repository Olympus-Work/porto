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
    // Only a rejected session token logs out. A 401 from /auth/login (wrong
    // password, no token sent) must reach the form so it can show the error.
    if (error.response?.status === 401 && error.config?.headers?.Authorization) {
      localStorage.removeItem('porto-token-v1');
      localStorage.removeItem('porto-user-v1');
      window.location.reload();
    }
    return Promise.reject(error);
  },
);
