import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '@environments/environment';

import { ImageFetchError, imageRetryDelay } from '@/utils/image-retry';

const MAX_RETRIES = 3;

@Injectable({
  providedIn: 'root'
})
export class ImageService {

  constructor(private http: HttpClient) {}

  /**
   * Fetches an image by URL and returns it as a Blob
   * @param url URL of the image to fetch
   * @returns Observable resolving to the Blob of the image
   */
  public fetchImageBlob(url: string): Observable<Blob> {
    return this.http.get(url, { responseType: 'blob' });
  }

  /**
   * Fetches an image by URL and returns it as a Base64 string
   * @param url URL of the image to fetch
   * @returns Observable resolving to the Base64 string of the image
   */
  public fetchImageBase64(url: string): Observable<string> {
    return this.http.get(url, { responseType: 'text' });
  }

  /**
   * Fetches an image by SHA. Retries when storage is overloaded or failing, or the connection
   * fails, but not when the image doesn't exist.
   * @param sha SHA hash of the image to fetch
   * @param signal Cancels the request and any retries
   * @returns ArrayBuffer of the image
   */
  public async fetchSupportedImageBySha(sha: string, signal?: AbortSignal): Promise<ArrayBuffer> {
    for (let attempt = 1; ; attempt++) {
      let error: ImageFetchError;

      try {
        const imageResponse = await fetch(environment.staticUrl + '/static/images/' + sha, {
          cache: 'force-cache',
          headers: {
            'Cache-Control': 'max-age=31536000' // 1 year
          },
          signal
        });

        if (imageResponse.ok) return await imageResponse.arrayBuffer();
        error = new ImageFetchError(sha, imageResponse.status);
      } catch (cause) {
        // The connection failed, before or during the response
        if (signal?.aborted) throw cause;
        error = new ImageFetchError(sha, 0);
      }

      if (!error.isTemporary || attempt > MAX_RETRIES) throw error;

      await new Promise((resolve) => setTimeout(resolve, imageRetryDelay(attempt)));
      signal?.throwIfAborted();
    }
  }
}
