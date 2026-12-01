import { Injectable, NgModule } from '@angular/core';

import { IntersectionObserverHooks, LAZYLOAD_IMAGE_HOOKS, LazyLoadImageModule } from 'ng-lazyload-image';
import { Observable, defer, retry, timer } from 'rxjs';

import { imageRetryDelay } from '@/utils/image-retry';
import { environment } from '@environments/environment';

type LazyImageAttributes = Parameters<IntersectionObserverHooks['loadImage']>[0];

const MAX_RETRIES = 5;

/**
 * ng-lazyload-image tries each image once and leaves the placeholder up if that fails. Storage
 * rejects some requests when many uncached images load together, so those are retried here.
 * Only images from our own storage are retried, not images in comments. Retries stop when the
 * image leaves the page or its URL changes.
 */
@Injectable()
export class RetryImageHooks extends IntersectionObserverHooks {

  override loadImage(attributes: LazyImageAttributes): Observable<string> {
    const image$ = defer(() => super.loadImage(attributes));
    if (!attributes.imagePath.startsWith(environment.staticUrl + '/')) return image$;

    return image$.pipe(
      retry({ count: MAX_RETRIES, delay: (_, attempt) => timer(imageRetryDelay(attempt)) })
    );
  }
}

/**
 * Use this instead of LazyLoadImageModule. Standalone components that import LazyLoadImageModule
 * get its default hooks, so replacing the hooks in the app config would have no effect.
 */
@NgModule({
  imports: [LazyLoadImageModule],
  exports: [LazyLoadImageModule],
  providers: [{ provide: LAZYLOAD_IMAGE_HOOKS, useClass: RetryImageHooks }]
})
export class LazyImageModule {}
